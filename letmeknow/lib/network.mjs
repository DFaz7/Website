// Protocol 1.3 on the phone (PROTOCOL.md, Network): this device's own id, and the owner's apps adding each other.
// After one pairing, each paired app lists every Let Me Know app on the owner's PCs (GET /v1/network), and the phone
// pairs the ones it doesn't have yet by itself (POST /v1/pair with "own": true). No DOM: the calls come in as
// arguments, so node --test covers it with fakes.
import { APP_NAMES, appFromUrl, tailnetSuffix } from "./status.mjs";
import { nameList } from "./setup.mjs";

export const PHONE_ID = /^[0-9a-f]{16}$/;
export const SYNC_MS = 10 * 60 * 1000; // a sync every 10 minutes while the app is open
export const NO_NETWORK_MS = 24 * 3600 * 1000; // an app without /v1/network (404) is asked again a day later
export const OWN_SKIP_MS = 3600 * 1000; // an address that refused an own pairing is not tried again for an hour
export const MAX_ADDS = 20; // own pairings tried per sync, one at a time
const MAX_ITEMS = 64; // apps read from one list (16 PCs with 3 apps each fit)
const MAX_HIDDEN = 200;

// This device's id: 16 random hex characters, made once and kept with the pairings. It lets the owner's PCs tell this
// device apart (a removal on one PC reaches the others), never who it belongs to.
export function makePhoneId(random = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  return [...random(8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const validPhoneId = (id) => typeof id === "string" && PHONE_ID.test(id);

// One app on one PC, as the lists and the hidden list name it: "<app>|<address in lower case>".
export const appKey = (app, url) => `${app}|${String(url || "").toLowerCase()}`;

const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/; // the test PCs in dev/mock_pc.py

// One app's list (GET /v1/network) as [{ app, url, host }]. Kept: a known app at an https address on the same
// tailnet as the app that listed it, on that app's own port (the test PCs: this computer, for one listed by it).
export function parseNetwork(raw, fromUrl) {
  const apps = raw && Array.isArray(raw.apps) ? raw.apps.slice(0, MAX_ITEMS) : [];
  const from = String(fromUrl || "").toLowerCase();
  const net = tailnetSuffix(from);
  const local = LOCAL.test(from);
  const out = [];
  for (const a of apps) {
    if (!a || typeof a !== "object" || !APP_NAMES[a.app] || typeof a.url !== "string") continue;
    const url = a.url.trim().toLowerCase().replace(/\/$/, "");
    const ok = local ? LOCAL.test(url) : !!net && tailnetSuffix(url) === net && appFromUrl(url) === a.app;
    if (!ok) continue;
    const host = typeof a.host === "string" && /^[a-z0-9-]{1,63}$/i.test(a.host) ? a.host
      : url.replace(/^https?:\/\//, "").split(/[.:]/)[0];
    out.push({ app: a.app, url, host });
  }
  return out;
}

// The lists of every app that answered, as one: each app on each PC once (the first list that names it wins).
export function mergeNetworks(lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const it of list || []) {
      const k = appKey(it.app, it.url);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(it);
    }
  }
  return out;
}

// Whether this device already has that app on that PC (an entry whose token stopped working counts: it shows Pair
// again, and is never paired again by itself).
export const isStored = (pcs, it) => pcs.some((p) => appKey(p.app, p.url) === appKey(it.app, it.url));

// The hidden list (apps removed on this device): removing hides, pairing by code shows again.
export function hide(hidden, app, url) {
  const k = appKey(app, url);
  return (hidden || []).includes(k) ? hidden : [...(hidden || []), k].slice(-MAX_HIDDEN);
}

export function unhide(hidden, app, url) {
  const k = appKey(app, url);
  return (hidden || []).filter((x) => x !== k);
}

// Whether to ask this entry for its list now: not while a 404 said it has none (for a day).
export const netDue = (pc, now) => !(pc.netOffUntil > now);

// The addresses still refused (an own pairing answered 403 "own" within the hour), without the old ones.
export function liveSkips(skip, now) {
  const out = {};
  for (const [k, until] of Object.entries(skip || {})) if (typeof until === "number" && until > now) out[k] = until;
  return out;
}

// The apps to pair: listed, not on this device, not hidden, not refused within the hour. In list order.
export function toAdd({ items, pcs, hidden = [], skip = {}, now = Date.now() }) {
  return items.filter((it) => {
    const k = appKey(it.app, it.url);
    return !isStored(pcs, it) && !hidden.includes(k) && !(skip[k] > now);
  });
}

// The entry a pairing answer makes, the same for a code and an own pairing. p: { app, url, pc, name } as far as
// known before the answer (the QR code, the list).
export function pairedEntry(p, r, now = Date.now()) {
  const app = APP_NAMES[r.app] ? r.app : p.app || appFromUrl(p.url);
  return {
    app, url: p.url, pc: (r.pc && r.pc.id) || p.pc || "", name: (r.pc && r.pc.name) || p.name || "",
    token: r.token, deviceId: r.device_id || "", vapid: typeof r.vapid_public_key === "string" ? r.vapid_public_key : "",
    pushEndpoint: "", pairedAt: now, rotatedAt: now,
  };
}

// One sync. Asks every paired entry that may have a list (in parallel), sends this device's id once to each app that
// speaks 1.3 and hasn't had it, then pairs the listed apps this device doesn't have, one at a time, at most `max`.
//   pcs, hidden, skip: the entries, the hidden list and the refused addresses now;
//   network(pc) -> the list (GET /v1/network); setPhone(pc) -> PUT /v1/devices/me {phone};
//   pairOwn(url) -> the pairing answer (POST /v1/pair {"own":true}); each throws an ApiError (lib/api.mjs);
//   stored(item, answer) -> keeps the new entry (awaited before the next pairing);
//   current() -> { pcs, hidden } as they are now, so an app paired or removed meanwhile is left alone.
// { patches: [[key, patch]], skip, added: [{ app, url, host, name }] }.
export async function syncNetwork({ pcs, hidden = [], skip = {}, now = Date.now(), network, setPhone, pairOwn, stored,
  current = null, max = MAX_ADDS }) {
  const patches = [];
  const sendPhone = async (pc) => {
    if (pc.phoneSent || !setPhone) return;
    try {
      await setPhone(pc);
      patches.push([pc.key, { phoneSent: true }]);
    } catch {
      // tried again at the next sync
    }
  };
  const lists = await Promise.all(pcs.map(async (pc) => {
    if (!netDue(pc, now)) return [];
    try {
      const raw = await network(pc);
      await sendPhone(pc);
      return parseNetwork(raw, pc.url);
    } catch (e) {
      const kind = e && e.kind;
      if (kind === "http" && e.status === 404) patches.push([pc.key, { netOffUntil: now + NO_NETWORK_MS }]);
      else if (kind === "own") await sendPhone(pc); // speaks 1.3, but doesn't count this request as the owner's
      return []; // "token", "offline", anything else: skipped this time
    }
  }));
  const items = mergeNetworks(lists);
  const next = liveSkips(skip, now);
  const added = [];
  let tries = 0;
  for (const it of items) {
    if (tries >= max) break;
    const cur = current ? current() : { pcs, hidden };
    if (!toAdd({ items: [it], pcs: cur.pcs, hidden: cur.hidden || [], skip: next, now }).length) continue;
    tries++;
    try {
      const r = await pairOwn(it.url);
      if (!r || typeof r.token !== "string" || !r.token) continue;
      await stored(it, r);
      added.push({ ...it, name: (r.pc && typeof r.pc.name === "string" && r.pc.name) || it.host.toUpperCase() });
    } catch (e) {
      // Not the owner's device here, or this phone was removed on the owner's PCs: left alone for an hour. A full
      // device list stays full until someone removes one, so it waits the same.
      if (e && (e.kind === "own" || e.kind === "full")) next[appKey(it.app, it.url)] = now + OWN_SKIP_MS;
    }
  }
  return { patches, skip: next, added };
}

// The one short notice after a sync added apps: "Added 3 apps from your PCs: TabGod on DF7, SMU on DF6 and ...".
export function addedText(added) {
  const names = (added || []).map((a) => `${APP_NAMES[a.app] || "An app"} on ${a.name || a.host}`);
  if (!names.length) return "";
  if (names.length === 1) return `Added ${names[0]} from your PCs.`;
  const shown = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
  return `Added ${names.length} apps from your PCs: ${nameList(shown)}.`;
}
