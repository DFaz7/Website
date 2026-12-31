// What this device remembers, in localStorage on the site's origin (an installed Home Screen app has its own copy).
// { v: 1, deviceName, theme: "dark" | "light", pcs: [{ key, app, url, pc, name, token, deviceId, vapid, pushEndpoint,
//   pairedAt, rotatedAt, oldToken, rotateTriedAt, via, phoneSent, mine,
//   nameOwed }], phoneId, hidden: ["<app>|<url>"],
//   ownSkip: { "<app>|<url>": until }, hiddenTold, subKey, resent, gone, by }  (oldToken: kept until the new token has worked, lib/tokens.mjs;
//   nameOwed: this PC hasn't been told this device's new name yet; phoneId, hidden, hiddenTold, ownSkip, via, phoneSent:
//   lib/network.mjs; subKey: the alert key the push
//   subscription was made with; resent: the push address given again to PCs that had dropped it, lib/push.mjs;
//   mine: whether that PC counts this device as its owner's, absent until it has said, lib/network.mjs, push.alertKey;
//   refused, back, noAt, toldAt: lib/network.mjs, lib/push.mjs; wasBlocked, lost, repaired: app.js, Alerts;
//   gone, by: two windows, below). Kept apart: the last answers (lmk.v1.last) and the cleared warnings
//   (lmk.v1.cleared).
import { appKey } from "./network.mjs";

export const KEY = "lmk.v1";
// Written by a version that joins its list with another window's (2.8.0 on). One before it writes its own list whole,
// however old that is, and never carries this mark.
const BY = 2;
// What the newest version saved last: a window of an older one can write over KEY, never over this.
const OWN = "lmk.v1.own";
const MAX_GONE = 200;

function blank() {
  return { v: 1, deviceName: "", theme: "dark", pcs: [], phoneId: "", hidden: [], hiddenTold: {}, ownSkip: {}, subKey: "", gone: {} };
}

export function load() {
  const saved = loadSaved(), own = loadSaved(OWN);
  if (!saved) return own || blank();
  return own && saved.by !== BY ? join(own, own, saved) : saved;
}

const isMap = (v) => !!v && typeof v === "object" && !Array.isArray(v);

// The saved list as it is written, "" when there is none: whether another window has saved since.
export function savedText() {
  try {
    return localStorage.getItem(KEY) || "";
  } catch {
    return "";
  }
}

// What is saved now, or null when there is nothing that can be read.
export function loadSaved(key = KEY) {
  try {
    const s = JSON.parse(localStorage.getItem(key) || "null");
    if (s && s.v === 1 && Array.isArray(s.pcs)) {
      const out = { ...blank(), ...s, pcs: s.pcs.filter((p) => isMap(p) && typeof p.url === "string" && typeof p.key === "string") };
      out.hidden = Array.isArray(out.hidden) ? out.hidden.filter((k) => typeof k === "string") : [];
      if (!isMap(out.ownSkip)) out.ownSkip = {};
      if (!isMap(out.gone)) out.gone = {};
      out.hiddenTold = isMap(out.hiddenTold) ? Object.fromEntries(Object.entries(out.hiddenTold).filter(([, v]) => isMap(v))) : {};
      if (!isMap(out.lost)) delete out.lost;
      if (typeof out.subKey !== "string") out.subKey = "";
      return out;
    }
  } catch {
    // unreadable or blocked storage
  }
  return null;
}

// False when this device refused it. The pairings come first: with the storage full, the last answers make room for them.
export function save(state) {
  const text = JSON.stringify({ ...state, by: BY });
  for (const room of [false, true]) {
    try {
      if (room) for (const k of [LAST, OWN]) localStorage.removeItem(k);
      localStorage.setItem(KEY, text);
    } catch {
      continue; // once more with room made, then it is refused
    }
    try {
      localStorage.setItem(OWN, text);
    } catch {
      // no room for the second copy; an old one would bring back what has been removed since
      try {
        localStorage.removeItem(OWN);
      } catch {
        // blocked storage
      }
    }
    return true;
  }
  return false;
}

// ---------- Two windows ----------
// A browser tab beside the installed app, or two tabs, share one store, and each changes its own copy of the list.
// `base` is what this window last read or wrote, `mine` its list now, `saved` what is in the store now: every change
// made since `base` on either side is kept.

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const at = (pcs, p) => pcs.find((x) => appKey(x.app, x.url) === appKey(p.app, p.url));
// They belong together: a token without its own dates would be refused, or changed at the wrong time.
const TOKEN = ["token", "oldToken", "rotatedAt", "rotateTriedAt"];

// One paired app as both sides know it.
function joinPc(was, mine, saved) {
  if (mine.pairedAt !== saved.pairedAt) return (mine.pairedAt || 0) > (saved.pairedAt || 0) ? mine : saved; // paired again: that one's token works
  const out = { ...saved };
  const token = (p) => TOKEN.map((k) => p[k] ?? null);
  if (!same(token(mine), token(saved)) && (!was || !same(token(mine), token(was))) && (mine.rotatedAt || 0) >= (saved.rotatedAt || 0)) {
    for (const k of TOKEN) out[k] = mine[k];
  }
  for (const k of new Set([...Object.keys(mine), ...Object.keys(saved)])) {
    if (!TOKEN.includes(k) && (!was || !same(mine[k], was[k]))) out[k] = mine[k];
  }
  return out;
}

export function join(base, mine, saved) {
  if (saved.by !== BY) return joinOld(mine, saved);
  const out = { ...saved };
  for (const k of new Set([...Object.keys(mine), ...Object.keys(saved)])) if (k !== "pcs" && k !== "by" && !same(mine[k], base[k])) out[k] = mine[k];
  // Both hid or showed apps: every change counts.
  out.hidden = [...saved.hidden.filter((k) => mine.hidden.includes(k) || !base.hidden.includes(k)),
    ...mine.hidden.filter((k) => !saved.hidden.includes(k) && !base.hidden.includes(k))];
  out.gone = { ...saved.gone, ...mine.gone };
  out.pcs = [];
  for (const s of saved.pcs) {
    const was = at(base.pcs, s), m = at(mine.pcs, s);
    if (m) out.pcs.push(joinPc(was, m, s));
    else if (!was || (s.pairedAt || 0) > (was.pairedAt || 0)) out.pcs.push(s); // new there, not removed here
  }
  for (const m of mine.pcs) {
    const was = at(base.pcs, m);
    if (!at(saved.pcs, m) && (!was || (m.pairedAt || 0) > (was.pairedAt || 0))) out.pcs.push(m);
  }
  return out;
}

// `saved` was written by a window that still runs a version before 2.8.0: its list can be days old. Taken from it: an app
// paired there, a newer token, and an app removed there. (It can only remove what it had: nothing paired by 2.8.0 on.)
function joinOld(mine, saved) {
  const pcs = [], hidden = [...mine.hidden];
  for (const m of mine.pcs) {
    const s = at(saved.pcs, m), k = appKey(m.app, m.url);
    if (!s) {
      if (m.by !== BY && saved.hidden.includes(k) && !mine.hidden.includes(k)) hidden.push(k);
      else pcs.push(m);
    } else if (s.pairedAt !== m.pairedAt) pcs.push((s.pairedAt || 0) > (m.pairedAt || 0) ? s : m);
    else pcs.push((s.rotatedAt || 0) > (m.rotatedAt || 0) ? { ...m, ...Object.fromEntries(TOKEN.map((t) => [t, s[t]])) } : m);
  }
  for (const s of saved.pcs) if (!at(mine.pcs, s) && !((s.pairedAt || 0) <= mine.gone[appKey(s.app, s.url)])) pcs.push(s);
  const here = new Set(pcs.map((p) => appKey(p.app, p.url)));
  return { ...mine, pcs, hidden: hidden.filter((k) => !here.has(k)) };
}

// The number of the newest alert the person has seen in the list of recent alerts (the bell's dot; lib/alerts.mjs orderOf).
const SEEN = "lmk.v1.alertsSeenNo";

export function loadAlertsSeen() {
  try {
    return Number(localStorage.getItem(SEEN) ?? (localStorage.getItem("lmk.v1.alertsSeen") ? 0 : -1)); // (-1: the list hasn't been looked at yet; 0: only before 2.8.0)
  } catch {
    return -1;
  }
}

export function saveAlertsSeen(no) {
  try {
    localStorage.setItem(SEEN, String(no));
  } catch {
    // the dot shows again next time
  }
}

// One entry per PC and app: pairing the same PC's SMU again replaces the old entry.
export function pcKey(app, pcId, url) {
  return `${app || "?"}:${pcId || url}`;
}

// The entry another one with the same PC id would replace although it is at another address: a PC that was renamed, or
// a second PC made from the same disk image (Windows gives both one id). null when there is none.
export function sameIdElsewhere(state, pc) {
  if (!pc.pc || at(state.pcs, pc)) return null;
  return state.pcs.find((p) => p.app === pc.app && p.pc === pc.pc) || null;
}

// `apart`: sameIdElsewhere's PC still answers at its own address, so this is another PC and both stay.
export function upsertPc(state, pc, apart = false) {
  const here = at(state.pcs, pc);
  const key = here && here.pc === pc.pc ? here.key : pcKey(pc.app, pc.pc, pc.url) + (apart ? `@${pc.url}` : "");
  // (an entry at this very address goes too: Windows was installed anew there, and the old pairing went with it)
  const pcs = state.pcs.filter((p) => p.key !== key && p !== here);
  pcs.push({ ...pc, key, by: BY });
  return { ...state, pcs };
}

export function removePc(state, key) {
  const pc = state.pcs.find((p) => p.key === key);
  if (!pc) return state;
  const gone = Object.entries({ ...state.gone, [appKey(pc.app, pc.url)]: pc.pairedAt || 0 }).slice(-MAX_GONE);
  return { ...state, pcs: state.pcs.filter((p) => p.key !== key), gone: Object.fromEntries(gone) };
}

export function updatePc(state, key, patch) {
  return { ...state, pcs: state.pcs.map((p) => (p.key === key ? { ...p, ...patch } : p)) };
}

// The last answer from each PC, kept apart from the pairings so the list shows at once on open (marked as checking)
// and a PC that stops answering still shows what it last said. { [pc key]: { status, okAt } }
const LAST = "lmk.v1.last";

export function loadLast() {
  try {
    const s = JSON.parse(localStorage.getItem(LAST) || "null");
    if (s && typeof s === "object" && !Array.isArray(s)) return s;
  } catch {
    // unreadable or blocked storage: nothing known yet
  }
  return {};
}

export function saveLast(last) {
  try {
    localStorage.setItem(LAST, JSON.stringify(last));
    return true;
  } catch {
    return false;
  }
}

// Warnings the owner cleared on this device: an app that stopped answering mid-run, known by its last answer's time
// (lib/status.mjs dropped). { [pc key]: okAt }
const CLEARED = "lmk.v1.cleared";

export function loadCleared() {
  try {
    const s = JSON.parse(localStorage.getItem(CLEARED) || "null");
    if (s && typeof s === "object" && !Array.isArray(s)) {
      return Object.fromEntries(Object.entries(s).filter(([, v]) => typeof v === "number" && Number.isFinite(v)));
    }
  } catch {
    // unreadable or blocked storage: nothing cleared
  }
  return {};
}

export function saveCleared(cleared) {
  try {
    localStorage.setItem(CLEARED, JSON.stringify(cleared));
    return true;
  } catch {
    return false;
  }
}

// The PCs the service worker tells when the browser changes this device's push address (sw.js, "A new push address"):
// { key, pcs: [{ url, token, endpoint }] }. In IndexedDB, the one store both can read. Resolves to whether it was kept.
export const saveBook = (book) => keepFor("pcs", book);
// The tasks that need the person as the app sees them now, for the number on its icon while the app is closed
// (sw.js, "The number on the app's icon"): { at, tasks: { "<app>|<pc id>|<task id>": true } }.
export const saveNeeds = (needs) => keepFor("needs", needs);

// The alert that was tapped, as the worker keeps it until a page has it (sw.js, TAP_KEY). keptTap: it, or null.
// dropTap: this page has it.
export const keptTap = () => inTap("readonly", null);
export const dropTap = (tap) => inTap("readwrite", tap);

function inTap(mode, drop) {
  return new Promise((resolve) => {
    const late = setTimeout(resolve, 3000, null); // a store that hangs
    const done = (v) => {
      clearTimeout(late);
      resolve(v);
    };
    try {
      const r = indexedDB.open("lmk-push", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("book");
      r.onerror = () => done(null);
      r.onsuccess = () => {
        try {
          const s = r.result.transaction("book", mode).objectStore("book");
          const g = s.get("tap");
          g.onsuccess = () => {
            if (drop && g.result?.tap === drop) s.delete("tap");
            r.result.close();
            done(g.result || null);
          };
          g.onerror = () => done(null);
        } catch {
          done(null);
        }
      };
    } catch {
      done(null);
    }
  });
}

// When the last alert came to this device (sw.js, ARRIVED_KEY), 0 when none has.
export function lastArrived() {
  return new Promise((resolve) => {
    setTimeout(resolve, 3000, 0); // a store that hangs
    try {
      const r = indexedDB.open("lmk-push", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("book");
      r.onerror = () => resolve(0);
      r.onsuccess = () => {
        try {
          const g = r.result.transaction("book", "readonly").objectStore("book").get("arrived");
          g.onsuccess = () => {
            r.result.close();
            resolve(Number(g.result) || 0);
          };
          g.onerror = () => resolve(0);
        } catch {
          resolve(0);
        }
      };
    } catch {
      resolve(0);
    }
  });
}

function keepFor(key, value) {
  return new Promise((resolve) => {
    try {
      const r = indexedDB.open("lmk-push", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("book");
      r.onerror = () => resolve(false);
      r.onsuccess = () => {
        try {
          const w = r.result.transaction("book", "readwrite").objectStore("book").put(value, key);
          w.onsuccess = () => {
            r.result.close();
            resolve(true);
          };
          w.onerror = () => resolve(false);
        } catch {
          resolve(false);
        }
      };
    } catch {
      resolve(false); // no store here: only the app itself tells the PCs
    }
  });
}
