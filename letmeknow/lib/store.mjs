// What this device remembers, in localStorage on the site's origin (an installed Home Screen app has its own copy).
// { v: 1, deviceName, theme: "dark" | "light", pcs: [{ key, app, url, pc, name, token, deviceId, vapid, pushEndpoint,
//   pairedAt, rotatedAt, oldToken, rotateTriedAt, via, phoneSent, netOffUntil }], phoneId, hidden: ["<app>|<url>"],
//   ownSkip: { "<app>|<url>": until }, subKey }  (oldToken: kept until the new token has worked, lib/tokens.mjs;
//   phoneId, hidden, ownSkip, via, phoneSent, netOffUntil: lib/network.mjs; subKey: the alert key the push
//   subscription was made with, lib/push.mjs). Kept apart: the last answers (lmk.v1.last) and the cleared warnings
//   (lmk.v1.cleared).

const KEY = "lmk.v1";

function blank() {
  return { v: 1, deviceName: "", theme: "dark", pcs: [], phoneId: "", hidden: [], ownSkip: {}, subKey: "" };
}

export function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "null");
    if (s && s.v === 1 && Array.isArray(s.pcs)) {
      const out = { ...blank(), ...s };
      if (!Array.isArray(out.hidden)) out.hidden = [];
      if (!out.ownSkip || typeof out.ownSkip !== "object" || Array.isArray(out.ownSkip)) out.ownSkip = {};
      if (typeof out.subKey !== "string") out.subKey = "";
      return out;
    }
  } catch {
    // unreadable or blocked storage: start empty
  }
  return blank();
}

export function save(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

// One entry per PC and app: pairing the same PC's SMU again replaces the old entry.
export function pcKey(app, pcId, url) {
  return `${app || "?"}:${pcId || url}`;
}

export function upsertPc(state, pc) {
  const key = pcKey(pc.app, pc.pc, pc.url);
  const pcs = state.pcs.filter((p) => p.key !== key);
  pcs.push({ ...pc, key });
  return { ...state, pcs };
}

export function removePc(state, key) {
  return { ...state, pcs: state.pcs.filter((p) => p.key !== key) };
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
