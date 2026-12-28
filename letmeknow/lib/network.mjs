// Protocol 1.3 on the phone (PROTOCOL.md, Network): this device's own id, and the owner's apps adding each other.
// After one pairing, each paired app lists every Let Me Know app on the owner's PCs (GET /v1/network), and the phone
// pairs the ones it doesn't have yet by itself (POST /v1/pair with "own": true). No DOM: the calls come in as
// arguments, so node --test covers it with fakes.
import { APP_NAMES, appFromUrl, tailnetSuffix } from "./status.mjs";
import { nameList } from "./setup.mjs";

export const PHONE_ID = /^[0-9a-f]{16}$/;
export const SYNC_MS = 2 * 60 * 1000; // a sync every 2 minutes while the app is open
// An address that refused an own pairing is tried again by the next timed sync, but not each time the page is looked at:
// a PC takes 5 pairings a minute, and refused ones count.
export const OWN_SKIP_MS = 100 * 1000;
// After a pairing by code the owner's other PCs hear of it in a moment, or once they are on: one that still refuses is asked
// again at this pace, for this long.
export const BACK_SKIP_MS = 40 * 1000;
export const BACK_MS = 10 * 60 * 1000;
export const REPAIR_MS = 10 * 60 * 1000; // two devices with one id (a copied phone) would else take the token from each other for ever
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

// Whether this device already has that app on that PC (an entry whose token stopped working counts).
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

// An entry whose token the app no longer knows (its data was reset, or restored from an older copy) asks once more as the
// owner's device. The app decides: a phone that was removed is on its forgotten list and stays out (403 "own"), which only
// works for an app that has this device's id. After that refusal (`refused`, kept with the entry) only a code brings the
// device back: the list can get lost too, and it would let a removed phone in again. That code can be another app's of the
// same account (`back`, comeBack): the owner's PCs take the device off their lists together. `now` before pairedAt: this device's clock was put back.
export const mayRepair = (pc, now) => !!pc.phoneSent && !pc.refused && (!!pc.back || !(now >= pc.pairedAt && now - pc.pairedAt < REPAIR_MS));

// The entries that a pairing by code with `made` may bring back too: the other ones on its tailnet. Each keeps the mark
// `back` until its app knows this device again, or has refused it for BACK_MS (since `noAt`).
export function comeBack(pcs, made) {
  const net = (url) => (LOCAL.test(url) ? "local" : tailnetSuffix(url));
  const on = net(made.url);
  return on ? pcs.filter((p) => net(p.url) === on && appKey(p.app, p.url) !== appKey(made.app, made.url)).map((p) => p.key) : [];
}

// The addresses that refused a moment ago, without the old ones.
export function liveSkips(skip, now) {
  const out = {};
  for (const [k, until] of Object.entries(skip || {})) if (typeof until === "number" && until > now && until <= now + OWN_SKIP_MS) out[k] = until;
  return out;
}

// The apps to pair: listed, not on this device, not hidden, not refused a moment ago. In list order.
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

// Not the owner's device there, or this phone was removed on the owner's PCs; no room for another device; or too many
// pairings at once, which an app that has just started also says for half a minute. All wait for the next timed sync.
const REFUSED = ["own", "full", "slow"];

// One sync. Asks every paired entry that may have a list (in parallel), sends this device's id once to each app that
// speaks 1.3 and hasn't had it, then pairs again the entries whose token is refused and the listed apps this device
// doesn't have, one at a time, at most `max`.
//   pcs, hidden, skip: the entries, the hidden list and the refused addresses now;
//   network(pc) -> the list (GET /v1/network); setPhone(pc) -> PUT /v1/devices/me {phone};
//   pairOwn(url) -> the pairing answer (POST /v1/pair {"own":true}); each throws an ApiError (lib/api.mjs);
//   stored(item, answer) -> keeps the new entry (awaited before the next pairing); false: it was hidden meanwhile;
//   current() -> { pcs, hidden } as they are now, so an app paired or removed meanwhile is left alone.
//   refused: what the last sync returned as `missed`, for the addresses that aren't tried this time.
// { patches: [[key, patch]], skip, added: [{ app, url, host, name }], repaired: [the same],
//   soon: an app may still take this device back (`back`): sync again after BACK_SKIP_MS;
//   owned: [[key, true | false]], the PCs that count this device as their owner's, or don't, where that is new (push.alertKey);
//   items: every app listed, missed: [{ app, url, host, why: "own" | "full" | "hidden" }], lists: "ok" | "old" | "own" | "" (no list came: why) }.
export async function syncNetwork({ pcs, hidden = [], skip = {}, refused = [], now = Date.now(), network, setPhone, pairOwn, stored,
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
  const again = [], said = new Set(), owned = [];
  const whose = (pc, mine) => pc.mine !== mine && owned.push([pc.key, mine]);
  const lists = await Promise.all(pcs.map(async (pc) => {
    try {
      const raw = await network(pc);
      said.add("ok");
      whose(pc, true);
      await sendPhone(pc);
      return parseNetwork(raw, pc.url);
    } catch (e) {
      const kind = e && e.kind;
      if (kind === "http" && e.status === 404) said.add("old"); // before 1.3; asked again each time, it may be updated
      else if (kind === "own") {
        said.add("own");
        whose(pc, false);
        await sendPhone(pc); // speaks 1.3, but doesn't count this request as the owner's
      } else if (kind === "token" && mayRepair(pc, now)) again.push({ app: pc.app, url: pc.url, host: pc.name || pc.url, was: pc });
      return []; // "offline", anything else: skipped this time
    }
  }));
  const items = [...again, ...mergeNetworks(lists)];
  const next = liveSkips(skip, now);
  const added = [], repaired = [], missed = [];
  let tries = 0, soon = false;
  for (const { was, ...it } of items) {
    const cur = current ? current() : { pcs, hidden };
    const k = appKey(it.app, it.url);
    if (was) {
      if ((cur.hidden || []).includes(k)) continue; // just removed on this device: its last call is the removal
      if (next[k] > now && was.back) soon = true;
      if (next[k] > now || !cur.pcs.some((p) => appKey(p.app, p.url) === k && p.token === was.token)) continue;
    } else if (isStored(cur.pcs, it)) continue;
    else if ((cur.hidden || []).includes(k)) {
      missed.push({ ...it, why: "hidden" });
      continue;
    } else if (next[k] > now) {
      const before = refused.find((r) => appKey(r.app, r.url) === k);
      if (before) missed.push({ ...it, why: before.why });
      continue;
    }
    if (tries >= max) continue;
    tries++;
    try {
      const r = await pairOwn(it.url);
      if (!r || typeof r.token !== "string" || !r.token) continue;
      if ((await stored(it, r)) === false) continue;
      (was ? repaired : added).push({ ...it, name: (r.pc && typeof r.pc.name === "string" && r.pc.name) || it.host.toUpperCase() });
    } catch (e) {
      if (!e || !REFUSED.includes(e.kind)) continue; // no answer: the next sync
      const noAt = was && was.noAt > 0 && was.noAt <= now ? was.noAt : now;
      const waits = !!was && !!was.back && now - noAt < BACK_MS;
      if (waits) soon = true;
      next[k] = now + (waits ? BACK_SKIP_MS : OWN_SKIP_MS);
      if (was && e.kind === "own") patches.push([was.key, waits ? { noAt } : was.back ? { refused: true, back: false, noAt: 0 } : { refused: true }]);
      if (!was && e.kind !== "slow") missed.push({ ...it, why: e.kind }); // (a refused entry already shows Pair again)
    }
  }
  return { patches, owned, skip: next, soon, added, repaired, items, missed, lists: ["ok", "own", "old"].find((x) => said.has(x)) || "" };
}

// Which of the owner's apps are not on this device, why, and what to do: one plain line each, [] when none is missing.
export function missedLines(missed = []) {
  const on = (m) => `${APP_NAMES[m.app] || "An app"} on ${m.host}`;
  const of = (why) => missed.filter((m) => m.why === why).map(on);
  const names = (all) => nameList(all.length > 4 ? [...all.slice(0, 3), `${all.length - 3} more`] : all);
  const out = [];
  const own = of("own"), full = of("full"), hidden = of("hidden");
  if (own.length) out.push(`Not added: ${names(own)}. This device was removed there, or it uses another Tailscale account than that PC. To add it, open the app's Settings on the PC, look for phone alerts, then Pair a phone. Here, tap Add a PC.`);
  if (full.length) out.push(`Not added: ${names(full)}. The list of phones there is full. Remove one in the app's Settings on the PC, and this device is added by itself.`);
  if (hidden.length) out.push(`Hidden on this device: ${names(hidden)}. To bring ${hidden.length === 1 ? "it" : "them"} back, open Settings here and tap Show again.`);
  return out;
}

// Why no paired app could say which others there are, "" when one did (syncNetwork's `lists`). For Settings: a phone
// paired on purpose with someone else's PC has nothing to put right.
export function listsNote(lists) {
  if (lists === "old") return "Your other apps can't be added by themselves yet: the paired app is an older version. Update it on the PC.";
  if (lists === "own") return "Your other apps can't be added by themselves: the PC doesn't see this device as yours. If it is your own PC, check that Tailscale on both uses the same account.";
  return "";
}

// The hidden apps by name, for Settings ("tabgod|https://pc7.x.ts.net:8443" -> "TabGod on pc7").
export function hiddenNames(hidden) {
  return (hidden || []).map((k) => {
    const [app, url = ""] = String(k).split("|");
    return `${APP_NAMES[app] || "An app"} on ${url.replace(/^https?:\/\//, "").split(/[.:]/)[0] || "a PC"}`;
  });
}

// Takes this device off an app.
export async function removeHere({ url, token, old = "", remove }) {
  try {
    await remove(url, token);
  } catch (e) {
    // A new token that isn't confirmed yet (lib/tokens.mjs): the app may still know this device by the old one only.
    if (!(e && e.kind === "token" && old)) throw e;
    await remove(url, old);
  }
}

// What is kept of a hidden app once its removal worked. hello: its answer to /v1/hello, null for none. Before 1.4 an app
// keeps no hidden list: it is told again once it can (null: from the start).
export const toldNow = async (hello, app, pc, newest) => (hello && hello.network >= 2 ? { pc, last: (await newest(app, pc)) || "" } : null);

const MOST_WAIT_MS = 24 * 3600_000;
// (1.4) The owner's PCs pass this device on to each other, so an app hidden here before they did would come back and send
// alerts. Each hidden app that is there and speaks 1.4 is told once, with calls it has anyway: an own pairing, and at once
// its removal (DELETE /v1/devices/me), which puts this device on that app's own hidden list. Never an entry in the list.
//   items: the apps listed now; hidden() -> the hidden list as it is now; told: what this returned before, by appKey:
//   { token, old, pc } while the removal is owed (also from Remove, for an app that didn't answer then), { pc, last } once it
//   worked (last: the newest alert from there then, "" for none: a later one means the app has this device again, and it is
//   told again); either with { no, until } after a refusal: how many in a row, and when it is asked again;
//   hello(url); pairOwn(url); remove(url, token); newest(app, pc) -> the id of the newest alert kept from there, or "";
//   keep(k, v) -> saves one after each step (null: nothing to keep), so a removal that is owed outlives the page.
// The refused addresses go into `skip` (syncNetwork's, changed in place).
export async function tellHidden({ items, hidden, told = {}, skip = {}, now = Date.now(), hello, pairOwn, remove, newest, keep }) {
  const isHidden = (k) => hidden().includes(k);
  let out = Object.fromEntries(Object.entries(told).filter(([k, v]) => v && isHidden(k)));
  const set = (k, v) => {
    out = { ...out, [k]: v };
    if (!v) delete out[k];
    keep(k, v);
  };
  // What is owed goes first, to all at once: such an app may be on no list, and one that is off holds nothing up.
  const done = async (k, url, was) => {
    const app = k.split("|")[0];
    try {
      await removeHere({ url, token: was.token, old: was.old, remove });
      set(k, await toldNow(await hello(url).catch(() => null), app, was.pc, newest));
    } catch (e) {
      if (e && e.kind === "token") set(k, null); // it doesn't know that token (any more)
      // no answer: the next sync
    }
  };
  const owed = Object.entries(out).filter(([, v]) => v.token);
  await Promise.all(owed.map(([k, v]) => done(k, k.slice(k.indexOf("|") + 1), v)));
  let tries = 0;
  for (const it of items) {
    const k = appKey(it.app, it.url);
    if (!isHidden(k) || skip[k] > now || tries >= MAX_ADDS || owed.some(([x]) => x === k)) continue;
    const was = out[k];
    if (was && typeof was.last === "string") {
      const last = await newest(it.app, was.pc);
      if (!last || last === was.last) continue;
    }
    if (was && was.until > now && was.until <= now + MOST_WAIT_MS) continue;
    tries++;
    try {
      const h = await hello(it.url);
      if (!(h && h.network >= 2) || !isHidden(k)) continue; // before 1.4 nobody passes this device on to it
      const r = await pairOwn(it.url);
      if (!r || typeof r.token !== "string" || !r.token) continue;
      const owe = { token: r.token, pc: (r.pc && r.pc.id) || "" };
      set(k, owe);
      if (isHidden(k)) await done(k, it.url, owe); // (shown again meanwhile: the next sync adds it)
    } catch (e) {
      if (!e || !REFUSED.includes(e.kind)) continue; // no answer: the next sync
      skip[k] = now + OWN_SKIP_MS;
      if (e.kind === "slow") continue;
      // It may never let this device in: asked less and less often, once a day at least.
      const no = ((was && was.no) || 0) + 1;
      set(k, { ...was, no, until: now + Math.min(OWN_SKIP_MS * 2 ** no, MOST_WAIT_MS) });
    }
  }
  return out;
}

// The one short notice after a sync added apps: "Added 3 apps from your PCs: TabGod on Workshop PC, SMU on ...".
export function addedText(added) {
  const names = (added || []).map((a) => `${APP_NAMES[a.app] || "An app"} on ${a.name || a.host}`);
  if (!names.length) return "";
  if (names.length === 1) return `Added ${names[0]} from your PCs.`;
  const shown = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
  return `Added ${names.length} apps from your PCs: ${nameList(shown)}.`;
}
