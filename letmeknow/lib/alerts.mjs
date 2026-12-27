// The alert history the service worker keeps (sw.js, keepAlert): reading it for an alert's page and the list of
// recent alerts, and the words those pages show. The words are pure, so node --test covers them.

import { APP_NAMES, QUEFIX_TASK, fullNames } from "./status.mjs";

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

// A store that doesn't answer (it can hang after an iPhone has had the app asleep) counts as one without alerts: the
// page then says so, instead of staying empty.
const WAIT_MS = 4000;
async function run(mode, fn) {
  if (typeof indexedDB === "undefined") return null;
  let timer;
  try {
    return await Promise.race([ask(mode, fn), new Promise((_, no) => (timer = setTimeout(() => no(new Error("no answer")), WAIT_MS)))]);
  } finally {
    clearTimeout(timer);
  }
}

async function ask(mode, fn) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      let out = null;
      if (req) req.onsuccess = () => (out = req.result);
      tx.oncomplete = () => resolve(out);
      tx.onerror = tx.onabort = () => reject(tx.error); // storage full ends in abort, with no error event
    });
  } finally {
    db.close();
  }
}

// One alert, or null when this device doesn't have it (cleared, or kept on another device).
export async function getAlert(id) {
  try {
    return shown(await run("readonly", (s) => s.get(String(id))));
  } catch {
    return null;
  }
}

// The order alerts came in: counted by the worker, as this device's clock can be put back. The ones kept by a version
// before 2.8.0 have no number, and came first.
export const orderOf = (rec) => rec.no || 0;

// An alert kept by a version that didn't write the apps' full names yet.
function shown(rec) {
  if (!rec) return null;
  const names = [rec.taskName, rec.pcName];
  const full = (s) => (typeof s === "string" ? fullNames(s, names) : "");
  return { ...rec, title: full(rec.title), body: full(rec.body), todo: full(rec.todo) };
}

// Every kept alert, newest first.
export async function listAlerts() {
  try {
    const all = (await run("readonly", (s) => s.getAll())) || [];
    return all.map(shown).sort((a, b) => orderOf(b) - orderOf(a) || b.got - a.got);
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

// The label's colour for a kind: red needs the person, bad went wrong, amber may need a look, green is fine.
export function kindTone(rec) {
  if (rec.kind === "needs_you") return "red";
  if (rec.kind === "failed") return "bad";
  if (rec.kind === "stopped" || rec.kind === "queue") return "warn";
  if (rec.kind === "finished" || rec.kind === "test") return "ok";
  return "";
}

// An alert of TabGod's QueFix, whatever its kind: its button and its tap open QueFix.
export const isQuefix = (rec) => rec.kind === "queue" || (rec.app === "tabgod" && rec.task === QUEFIX_TASK);

// What to do about it: the sender's own words when it sent some, else the phone's. `buttons`: whether answer buttons
// are under it; `opens`: whether the button that opens its task (or QueFix) is there.
export function todoText(rec, buttons = false, opens = true) {
  if (rec.todo) return rec.todo;
  const pc = rec.pcName || "the PC";
  const app = appName(rec.app);
  switch (rec.kind) {
    case "needs_you":
      if (isQuefix(rec)) return opens ? "Open QueFix to see what is wrong and what to do." : `Look at QueFix in ${app} on ${pc}.`;
      return buttons ? `Answer below, or open ${app} on ${pc} to see what it needs.` : `Open ${app} on ${pc} to see what it needs.`;
    case "finished":
      return opens ? "Nothing to do. Open the task to see how it went." : "Nothing to do.";
    case "failed":
      return `Look at ${app} on ${pc}: the run stopped on an error. Fix what it says, then start the run again.`;
    case "stopped":
      if (rec.reason === "quiet") return `Check that ${pc} is on and ${app} is still running. The run carries on when it answers again.`;
      return `The run stopped on its own. Look at ${app} on ${pc} and start it again if it should still be running.`;
    case "queue":
      return opens ? "Open QueFix to see which profiles are near the front." : `Look at QueFix in ${app} on ${pc} to see which profiles are near the front.`;
    case "test":
      return "Nothing to do: alerts work on this device.";
    default:
      return `Open ${app} on ${pc} to see what's new.`;
  }
}

// "AnyPhone on Office PC", "Sign Me Up", "Let Me Know".
export function sourceText(rec) {
  const app = APP_NAMES[rec.app] || "";
  if (app && rec.pcName) return `${app} on ${rec.pcName}`;
  return app || rec.pcName || "Let Me Know";
}
