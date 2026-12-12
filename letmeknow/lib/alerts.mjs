// The alert history the service worker keeps (sw.js, keepAlert): reading it for an alert's page and the list of
// recent alerts, and the words those pages show. The words are pure, so node --test covers them.

import { APP_NAMES } from "./status.mjs";

const DB = "lmk-alerts";
const STORE = "alerts";

function open() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      const s = r.result.createObjectStore(STORE, { keyPath: "id" });
      s.createIndex("got", "got");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function run(mode, fn) {
  if (typeof indexedDB === "undefined") return null;
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      let out = null;
      if (req) req.onsuccess = () => (out = req.result);
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

// One alert, or null when this device doesn't have it (cleared, or kept on another device).
export async function getAlert(id) {
  try {
    return (await run("readonly", (s) => s.get(String(id)))) || null;
  } catch {
    return null;
  }
}

// Every kept alert, newest first.
export async function listAlerts() {
  try {
    const all = (await run("readonly", (s) => s.getAll())) || [];
    return all.sort((a, b) => b.got - a.got);
  } catch {
    return [];
  }
}

export async function markRead(id) {
  try {
    await run("readwrite", (s) => {
      const g = s.get(String(id));
      g.onsuccess = () => {
        if (g.result && !g.result.read) s.put({ ...g.result, read: true });
      };
      return null;
    });
  } catch {
    // best effort
  }
}

export async function clearAlerts() {
  try {
    await run("readwrite", (s) => s.clear());
  } catch {
    // best effort
  }
}

// ---------- Words ----------

export function appName(app) {
  return APP_NAMES[app] || (app ? app : "An app");
}

// The short label for what kind of alert it is.
export function kindLabel(rec) {
  switch (rec.kind) {
    case "needs_you":
      return "Needs you";
    case "finished":
      return "Finished";
    case "failed":
      return "Stopped on an error";
    case "stopped":
      return rec.reason === "quiet" ? "Went quiet" : "Stopped";
    case "queue":
      return "Near the front";
    case "test":
      return "Test";
    default:
      return "News";
  }
}

// The chip colour for a kind: red needs action, amber may, green is fine.
export function kindTone(rec) {
  if (rec.kind === "needs_you" || rec.kind === "failed") return "red";
  if (rec.kind === "stopped" || rec.kind === "queue") return "amber";
  if (rec.kind === "finished" || rec.kind === "test") return "green";
  return "";
}

// What to do about it: the sender's own words when it sent some, else the phone's.
export function todoText(rec) {
  if (rec.todo) return rec.todo;
  const pc = rec.pcName || "the PC";
  const app = appName(rec.app);
  switch (rec.kind) {
    case "needs_you":
      return rec.question ? `Answer below, or open ${app} on ${pc} to see what it needs.` : `Open ${app} on ${pc} to see what it needs.`;
    case "finished":
      return "Nothing to do. Open the task to see how it went.";
    case "failed":
      return `Look at ${app} on ${pc}: the run stopped on an error. Fix what it says, then start the run again.`;
    case "stopped":
      if (rec.reason === "quiet") return `Check that ${pc} is on and ${app} is still running. The run carries on when it answers again.`;
      return `The run stopped on its own. Look at ${app} on ${pc} and start it again if it should still be running.`;
    case "queue":
      return "Open QueFix to see which profiles are near the front.";
    case "test":
      return "Nothing to do: alerts work on this device.";
    default:
      return `Open ${app} on ${pc} to see what's new.`;
  }
}

// "AnyPhone on Office PC", "SMU", "Let Me Know".
export function sourceText(rec) {
  const app = APP_NAMES[rec.app] || "";
  if (app && rec.pcName) return `${app} on ${rec.pcName}`;
  return app || rec.pcName || "Let Me Know";
}
