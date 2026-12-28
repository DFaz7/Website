// Alerts: whether this browser can get them, the one push subscription, and which PCs know it. The browser objects
// (Notification, the service worker registration) come in as arguments, so node --test covers it with fakes.
import { b64urlToBytes } from "./status.mjs";

// What this browser can do about alerts:
//   "ok"      web push works here;
//   "install" an iPhone/iPad Safari tab: web push works only in the Home Screen app;
//   "old"     the Home Screen app on an iOS older than 16.4;
//   "none"    a browser without web push.
export function support({ ua = "", touchPoints = 0, standalone = false, hasPush = false } = {}) {
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
  if (ios && !standalone) return "install";
  if (hasPush) return "ok";
  return ios ? "old" : "none";
}

// What `job` gives, or an error with `stuck` when the browser doesn't answer in time: an iPhone's alert service can hang,
// and everything that keeps alerts on waits for it.
export const BROWSER_MS = 8000;
export function within(job, ms = BROWSER_MS) {
  let timer;
  const late = new Promise((_, no) => (timer = setTimeout(() => no(Object.assign(new Error("no answer"), { stuck: true })), ms)));
  return Promise.race([job, late]).finally(() => clearTimeout(timer));
}

function bytes(key) {
  try {
    return b64urlToBytes(key);
  } catch {
    return null;
  }
}

export function keysEqual(a, b) {
  const x = typeof a === "string" ? bytes(a) : a ? new Uint8Array(a) : null;
  const y = typeof b === "string" ? bytes(b) : b ? new Uint8Array(b) : null;
  return !!x && !!y && x.length > 0 && x.length === y.length && x.every((v, i) => v === y[i]);
}

// The alert key this device subscribes with: the one most of the person's own PCs share (ties: the PC paired first). Every
// PC should send the same one (PROTOCOL.md, Push); a PC with another key can't reach this device. Whose a PC is, it says
// itself (`mine`, lib/network.mjs syncNetwork). One that hasn't said yet has no say of its own: put before a friend's it would
// move the subscription to its key for a moment, and the PCs that had this device's alerts would lose it. But one that has
// the alerts now counts until it has said: it may be the person's own, off since before the app asked, and the key moved away
// from it would leave it with a dead address. Not when it shares its key with a PC that said no: that is the same friend's.
export function alertKey(pcs) {
  const can = pcs.filter((p) => p.vapid);
  const friends = can.filter((p) => p.mine === false);
  const has = (p) => p.mine !== false && !!p.pushEndpoint && !friends.some((f) => keysEqual(f.vapid, p.vapid));
  const from = can.some((p) => p.mine === true) ? can.filter((p) => p.mine === true || has(p)) : can;
  const n = new Map();
  for (const p of from) n.set(p.vapid, (n.get(p.vapid) || 0) + 1);
  let best = "", most = 0;
  for (const [k, c] of n) {
    if (c > most) {
      best = k;
      most = c;
    }
  }
  return best;
}

// PCs whose alerts can't reach this device: their key isn't the one it subscribes with.
export function otherKeyPcs(pcs) {
  const key = alertKey(pcs);
  return pcs.filter((p) => p.vapid && !keysEqual(p.vapid, key));
}

// true / false, or null when the browser doesn't say which key a subscription was made with.
export function subKeyMatches(sub, key) {
  const k = sub && sub.options && sub.options.applicationServerKey;
  if (!k) return null;
  return keysEqual(k, key);
}

// Asks for permission. Call it straight from a tap, before any await: browsers only ask inside a user gesture.
export function askPermission(N) {
  if (!N) return Promise.resolve("denied");
  if (N.permission !== "default") return Promise.resolve(N.permission);
  try {
    let done;
    const viaCallback = new Promise((resolve) => {
      done = resolve;
    });
    const r = N.requestPermission(done); // old Safari answers through the callback only
    return r && typeof r.then === "function" ? r.then((x) => x || N.permission, () => N.permission) : viaCallback;
  } catch {
    return Promise.resolve(N.permission);
  }
}

// Starts alerts from inside a tap: iOS asks for permission, and subscribes, only straight from a user gesture, so both
// calls are made here before any await (the pairing's network call comes after). Without a key yet (the very first
// PC: its key comes with the pairing answer) only permission is asked; subscribing then follows the pairing.
// { asked: Promise<permission>, subscribed: Promise<subscription | null> }.
export function startInTap({ N, reg, key }) {
  const asked = askPermission(N);
  let subscribed = Promise.resolve(null);
  if (reg && key && N && N.permission !== "denied") {
    try {
      // (the browser asks for permission here too: only the time after the person's answer is limited)
      const job = Promise.resolve(reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(key) }));
      subscribed = Promise.race([job, asked.then(() => within(job))]).catch(() => null);
    } catch {
      subscribed = Promise.resolve(null);
    }
  }
  return { asked, subscribed };
}

// Whether a subscription fits `key`: the browser's own word when it gives one, else the key this device kept as the
// one it last subscribed with (`madeWith`). With neither, it is taken to fit.
export function subFits(sub, key, madeWith = "") {
  const m = subKeyMatches(sub, key);
  if (m !== null) return m;
  return !madeWith || keysEqual(madeWith, key);
}

// The subscription for `key`: the current one when it fits, else a new one (an old one made with another key is
// dropped first: one registration holds one subscription, bound to one key). Throws when subscribe() fails.
// `renew`: the push service no longer takes the address, so the subscription is made anew even when its key fits.
// Throws an error with `stuck` when the browser doesn't answer, and one with `kept` (the old subscription) when `online` says
// that there is no internet: a browser holds one subscription, so the old one has to go before a new one can be asked for,
// and without internet none would come.
const always = async () => true;
export async function ensureSubscription(reg, key, madeWith = "", renew = false, online = always) {
  let sub = null;
  try {
    sub = await within(reg.pushManager.getSubscription());
  } catch (e) {
    if (e && e.stuck) throw e;
    sub = null;
  }
  if (sub && !renew && subFits(sub, key, madeWith)) return { sub, fresh: false };
  const subscribe = () => within(reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(key) }));
  if (sub) {
    if (!(await online())) throw Object.assign(new Error("no internet"), { kept: sub });
    try {
      await within(sub.unsubscribe());
    } catch (e) {
      if (e && e.stuck) throw e;
      // subscribe() below replaces it or says why not
    }
    // Nothing is left now: a new one that doesn't come at once is asked for again.
    return { sub: await subscribe().catch((e) => (e && e.stuck ? Promise.reject(e) : subscribe())), fresh: true };
  }
  return { sub: await subscribe(), fresh: true };
}

// Tells every PC what it needs to know, in parallel: PCs with this device's alert key get the subscription when its
// endpoint isn't the one they were last given; PCs with another key, or all of them when `sub` is null (alerts
// blocked), are told to stop when they had one. Returns the store patches to keep and the PCs that didn't answer
// (tried again later). The subscription goes with the key it was made with (PROTOCOL.md 1.2): a PC whose own key
// differs answers 409 "key" with its key, which is kept for that PC (`rekeyed`) so it shows as a PC with another key.
export async function syncPcs(pcs, sub, key, setMe) {
  const endpoint = sub ? sub.endpoint : "";
  const json = sub ? (typeof sub.toJSON === "function" ? sub.toJSON() : sub) : null;
  const patches = [], failed = [], rekeyed = [];
  await Promise.all(pcs.map(async (pc) => {
    const ours = !!sub && !!pc.vapid && keysEqual(pc.vapid, key);
    const want = ours ? endpoint : "";
    if ((pc.pushEndpoint || "") === want) return;
    try {
      await setMe(pc, ours ? { push: json, vapid_public_key: key } : { push: null });
      patches.push([pc.key, { pushEndpoint: want }]);
    } catch (e) {
      const theirs = e && e.kind === "key" && e.data && typeof e.data.vapid_public_key === "string" ? e.data.vapid_public_key : null;
      if (theirs !== null && !keysEqual(theirs, pc.vapid)) {
        patches.push([pc.key, { vapid: theirs, pushEndpoint: "" }]);
        rekeyed.push(pc.key);
      } else failed.push([pc.key, (e && e.kind) || "http"]);
    }
  }));
  return { patches, failed, rekeyed };
}

// A PC's /v1/status (1.2) says which alert key it signs with. The store patch when that differs from the one kept
// for it, else null. An old PC that doesn't send the field keeps its key; "" is a PC with no key now. The PC drops
// its subscriptions when its key changes, so one whose new key is this device's alert key gets it sent again.
export function keyFromStatus(pcs, pcKey, raw) {
  const pc = pcs.find((p) => p.key === pcKey);
  const k = raw && typeof raw === "object" ? raw.vapid_public_key : undefined;
  if (!pc || typeof k !== "string" || k.length > 200) return null;
  if (k === (pc.vapid || "") || (k && keysEqual(k, pc.vapid))) return null;
  const next = pcs.map((p) => (p.key === pcKey ? { ...p, vapid: k } : p));
  const ours = !!k && keysEqual(k, alertKey(next));
  return ours ? { vapid: k, pushEndpoint: "" } : { vapid: k };
}

// PCs that dropped this device's subscription (their push service said it was gone, PROTOCOL.md Push): their
// GET /v1/devices shows push:false for "me" although this device thinks they have `endpoint`. Their keys, so the
// subscription is sent again. A PC that doesn't answer is left as it is.
export async function forgotten(pcs, endpoint, devices) {
  const out = [];
  if (!endpoint || !devices) return out;
  await Promise.all(pcs.filter((p) => p.pushEndpoint === endpoint).map(async (pc) => {
    try {
      const r = await devices(pc);
      const me = (r && Array.isArray(r.devices) ? r.devices : []).find((d) => d && d.me === true);
      if (me && me.push === false) out.push(pc.key);
    } catch {
      // can't tell now: checked again next open
    }
  }));
  return out;
}

// Keeps alerts on without asking: with permission granted, makes sure the subscription is there and fits the key,
// and every PC has it (with `devices`, also those that dropped it: see forgotten). Nothing here subscribes unless
// permission is already granted. With permission denied, PCs that had it are told to stop. Otherwise nothing is done.
// { sub, key, patches, failed, rekeyed, error }: error is "subscribe" when the browser refused a new subscription,
// "stuck" when it didn't answer, "network" without internet (then sub is the one there was, if any); key is the alert key used. `subKey`: the key this device last subscribed with (1.3: when the PCs' shared key moves,
// a browser that doesn't say which key its subscription has is subscribed again with the new one all the same).
// `resent`: { endpoint, pcs } as the last call returned it: the PCs given this address again after they had dropped it.
// One that has dropped it once more was told by its push service that nobody is there: the browser holds on to a dead
// address, and a new one is made (`renew` does that at once, and tells every PC). At most one a day (resent.renewedAt):
// an app that says "no push" whatever it is given must not cost the other PCs their address again and again.
// `now`: with it, each check also gives the address again to a PC that was last told more than a day ago (toldAt). A PC
// can hold an older address than it says (a list put back from a copy), and the push service may take that one without
// a word although nothing arrives. Being told twice does no harm, so one that doesn't answer then isn't in `failed`.
export const DAY_MS = 24 * 3600 * 1000;
export async function keepAlertsOn({ permission, reg, pcs, setMe, devices = null, subKey = "", resent = null, renew = false, now = 0, online = always }) {
  const key = alertKey(pcs);
  const none = { sub: null, key, patches: [], failed: [], rekeyed: [], error: "" };
  if (!reg || !key) return none;
  if (permission === "denied") return { ...none, ...(await syncPcs(pcs, null, key, setMe)) };
  if (permission !== "granted") return none;
  const failedBy = async (e) => (e && e.kept ? { ...none, sub: e.kept, error: "network" } : { ...none, error: e && e.stuck ? "stuck" : (await online()) ? "subscribe" : "network" });
  const thisDay = (t) => !!now && now >= t && now - t < DAY_MS;
  let sub;
  try {
    ({ sub } = await ensureSubscription(reg, key, subKey, renew, online));
  } catch (e) {
    return failedBy(e);
  }
  let lost = await forgotten(pcs, sub.endpoint, devices);
  let again = resent && resent.endpoint === sub.endpoint && Array.isArray(resent.pcs) ? resent.pcs : [];
  let renewedAt = (resent && resent.renewedAt) || 0;
  if (lost.some((k) => again.includes(k)) && !thisDay(renewedAt)) {
    try {
      ({ sub } = await ensureSubscription(reg, key, subKey, true, online));
    } catch (e) {
      return failedBy(e);
    }
    lost = again = [];
    renewedAt = now;
  }
  const ours = (p) => !!p.vapid && keysEqual(p.vapid, key);
  const due = now && devices && !renew ? pcs.filter((p) => ours(p) && p.pushEndpoint === sub.endpoint && !lost.includes(p.key) && !thisDay(p.toldAt || 0)).map((p) => p.key) : [];
  const known = pcs.map((p) => ((renew && ours(p)) || lost.includes(p.key) || due.includes(p.key) ? { ...p, pushEndpoint: "" } : p));
  const r = await syncPcs(known, sub, key, setMe);
  return { sub, key, ...r, error: "",
    patches: now ? r.patches.map(([k, patch]) => [k, patch.pushEndpoint ? { ...patch, toldAt: now } : patch]) : r.patches,
    failed: r.failed.filter(([k]) => !due.includes(k)),
    resent: { endpoint: sub.endpoint, pcs: [...new Set([...again, ...lost])], ...(renewedAt ? { renewedAt } : {}) } };
}

// (1.3) Alerts were on, the alert key has moved since (the owner's PCs agreed on one key, PROTOCOL.md 1.3), and the
// browser wouldn't subscribe again outside a tap (iPhone): the phone says "Alerts need turning on again" with a Turn
// on button, which subscribes inside the tap. st: alertsState; subKey: the key this device last subscribed with.
export function needsTurningOnAgain({ st, subKey, pcs }) {
  if (st !== "off" || !subKey) return false;
  const key = alertKey(pcs);
  return !!key && !keysEqual(subKey, key);
}

// What the alerts card says: "on" | "off" | "blocked" | "install" | "old" | "none" | "nopc" | "nokey" | "stuck" |
// "checking". `known`: the browser has said whether this device has an address; until then nothing is offered.
export function alertsState({ supported, permission, sub, pcs, stuck = false, known = true }) {
  if (supported !== "ok") return supported;
  if (!pcs.length) return "nopc";
  if (!alertKey(pcs)) return "nokey";
  if (permission === "denied") return "blocked";
  if (permission === "granted" && stuck) return "stuck"; // the browser doesn't say whether they are on
  if (permission === "granted" && sub) return "on";
  if (permission === "granted" && !known) return "checking";
  return "off";
}
