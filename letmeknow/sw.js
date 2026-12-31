// Let Me Know service worker: the app shell offline, updates, and alerts.
// VERSION must match app.js; a change here is what makes phones pick up a new version.
const VERSION = "2.10.1";
const CACHE = `lmk-${VERSION}`;
const LOCAL = ["localhost", "127.0.0.1"].includes(self.location.hostname);
const SHELL = [
  "./",
  "index.html",
  "app.css",
  "app.js",
  "theme.js",
  "rescue.js",
  "lib/alerts.mjs",
  "lib/answer.mjs",
  "lib/api.mjs",
  "lib/nav.mjs",
  "lib/network.mjs",
  "lib/patch.mjs",
  "lib/push.mjs",
  "lib/report.mjs",
  "lib/scan.mjs",
  "lib/setup.mjs",
  "lib/status.mjs",
  "lib/store.mjs",
  "lib/tokens.mjs",
  "lib/updating.mjs",
  "lib/whatsnew.mjs",
  "manifest.webmanifest",
  "icons/icon.svg",
  "icons/icon-192.png",
  "icons/badge-96.png",
  "icons/apple-touch-icon.png",
];
// Kept on first use instead of at install (see the fetch handler).
const LAZY = ["vendor/jsqr.js"];
// The fingerprint of each of them in this version, written by dev/stamp.mjs.
const SUMS = {
  "./": "ca2a1a1120dae46a",
  "index.html": "ca2a1a1120dae46a",
  "app.css": "50da7c8ad5288fc6",
  "app.js": "e1a0158de2bdf167",
  "theme.js": "e89ca3abdea88f10",
  "rescue.js": "ca9213857e2c4101",
  "lib/alerts.mjs": "eda9b3a3c26b4e57",
  "lib/answer.mjs": "c6fa721c121b5022",
  "lib/api.mjs": "e99c0e5844877162",
  "lib/nav.mjs": "08ea8f8dbcfe24d0",
  "lib/network.mjs": "75f3d3f3ea5f2d6f",
  "lib/patch.mjs": "5fbb25565ecd208e",
  "lib/push.mjs": "70a94b8088c88727",
  "lib/report.mjs": "1e2ba2c99c521eef",
  "lib/scan.mjs": "b7a538cf308586d3",
  "lib/setup.mjs": "7e71b086d029d5b7",
  "lib/status.mjs": "888ca179d65f64b8",
  "lib/store.mjs": "a8a3191b3e39d2c9",
  "lib/tokens.mjs": "30585beb93bfd5fd",
  "lib/updating.mjs": "9ee10da3f2b024e3",
  "lib/whatsnew.mjs": "12701d49b41f5b22",
  "manifest.webmanifest": "f36d04adf78d4b3e",
  "icons/icon.svg": "e91bade13658f218",
  "icons/icon-192.png": "0916829e8afe6f7a",
  "icons/badge-96.png": "653ee8e3bd83f1ac",
  "icons/apple-touch-icon.png": "fe08ab615ac20af8",
};

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      let done = 0;
      const files = await Promise.all(SHELL.map(async (u) => {
        const res = await fetch(new Request(u, { cache: "reload" }));
        if (!res.ok) throw new Error(`${u}: ${res.status}`);
        // For some minutes after a release the site can hand out old copies of some files with this new worker (it keeps
        // each file on its own). One of them would stay, and could stop the app from starting, until the release after
        // this one: refused here, the browser tries the whole install again at its next check.
        if (!LOCAL && (await sumOf(await res.clone().arrayBuffer())) !== SUMS[u]) throw new Error(`${u}: the site has not caught up yet`);
        tellProgress(++done, SHELL.length);
        // Cloudflare Pages answers index.html with a redirect to the folder, and a browser refuses a redirected answer for
        // a page it is opening: kept as a plain one.
        return [u, res.redirected ? new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers: res.headers }) : res];
      }));
      const c = await caches.open(CACHE);
      await Promise.all(files.map(([u, res]) => c.put(u, res)));
    })(),
  );
  // No skipWaiting here: the app asks for it when a reload can lose nothing, else it offers the update.
});

// A file's fingerprint: the start of its SHA-256, line endings not counted (dev/stamp.mjs makes the same).
async function sumOf(buffer) {
  const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(buffer).filter((b) => b !== 13)));
  return [...sum.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The app's open windows, the one used last first. Another page of the same site is none of them.
async function windows() {
  const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const app = new URL("./", self.location).href;
  return all.filter((w) => w.url.startsWith(app));
}

// How far the download is, for an open page that is waiting for it (lib/updating.mjs). Never holds the install up.
async function tellProgress(done, total) {
  try {
    for (const w of await windows()) w.postMessage({ type: "progress", done, total });
  } catch {
    // nobody to tell
  }
}

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // (storage that doesn't answer never holds the new version up: the next one cleans up)
      const old = (await inTime(caches.keys()).catch(() => null)) || [];
      await inTime(Promise.all(old.filter((k) => k.startsWith("lmk-") && k !== CACHE).map((k) => caches.delete(k)))).catch(() => {});
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "skip-waiting") self.skipWaiting();
});

// Only this app's own files come from the cache; calls to the PCs always go to the network.
self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(new URL("./", self.location).pathname)) return;
  if (LOCAL) return; // testing on this computer: always the files on disk
  event.respondWith(
    (async () => {
      // (a phone whose storage is full or broken: everything from the network then)
      const cache = await caches.open(CACHE).catch(() => null);
      const key = req.mode === "navigate" ? "index.html" : req;
      const hit = await cache?.match(key, { ignoreSearch: req.mode === "navigate" }).catch(() => null);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        // The QR decoder (257 KB, only where the browser has no BarcodeDetector) isn't fetched up front: it is kept the
        // first time the scanner loads it, so it works offline from then on.
        if (LAZY.some((f) => url.pathname.endsWith(`/${f}`)) && res.ok) await cache?.put(req, res.clone()).catch(() => {});
        return res;
      } catch {
        return Response.error(); // never the page in place of a script: that would count as loaded
      }
    })(),
  );
});

// Alerts. iOS needs every push to show a notification, so an unreadable one still shows something.
function readPush(event) {
  try {
    const p = event.data ? event.data.json() : {};
    return p && typeof p === "object" && !Array.isArray(p) ? p : {};
  } catch {
    return {};
  }
}

const APP = { smu: "Sign Me Up", tabgod: "TabGod", anyphone: "AnyPhone" };
// A needs_you the PC can take an answer to shows these as the alert's buttons (where the browser shows buttons:
// not on iPhone or iPad, where the app's own page for that alert has them). The same words as lib/answer.mjs: what is
// skipped goes by what Sign Me Up waits for, which ends the alert's body ("<task>: <reason>").
const ANSWER_LABELS = { skip: "Skip", do_it: "I'll do it", retry: "Retry" };
const LABELS_BY_REASON = {
  "needs attention": { skip: "Skip this person" },
  "a question": { skip: "Skip this question" },
  "is this the form's email?": { do_it: "Yes, carry on", skip: "No, not this one" },
};
function answerLabels(app, body) {
  const s = String(body || "").toLowerCase();
  const hit = app === "smu" && Object.entries(LABELS_BY_REASON).find(([reason]) => s === reason || s.endsWith(`: ${reason}`));
  return { ...ANSWER_LABELS, ...(hit ? hit[1] : {}) };
}
// A notification shows two buttons at most on Android: in the order of the app's own pages (lib/answer.mjs ORDER), so that it
// is the step that can't be undone that is left to the alert's page.
const ANSWER_ORDER = ["do_it", "retry", "skip"];
const answerActions = (answers, app, body) => ANSWER_ORDER.filter((a) => answers.includes(a)).map((a) => ({ action: a, title: answerLabels(app, body)[a] }));

// The same second guard as the app's own (lib/status.mjs scrub): email and IP addresses never reach the screen.
function scrub(s) {
  return s
    .replace(/[^\s@<>()"',;]+@[^\s@<>()"',;]+\.[a-z]{2,}/gi, "[email]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[address]")
    .replace(/\b(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}\b/gi, "[address]");
}

// The apps' full names in their own messages, the same as lib/status.mjs fullNames.
function fullNames(s, names = []) {
  const keep = names.filter((n) => n && /SMU|IWM/.test(n)).sort((a, b) => b.length - a.length);
  const parts = keep.length ? s.split(new RegExp(`(${keep.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`)) : [s];
  return parts.map((part, i) => (i % 2 ? part : part
    .replace(/\b([Aa])n SMU\b/g, "$1 SMU")
    .replace(/(^|[^\w./\\-])(SMU|IWM)(?![\w/\\-]|\.\w)/g, (m, before, app) => before + (app === "SMU" ? "Sign Me Up" : "It Wasn't Me")))).join("");
}

function short(s, n) {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}
const clean = (s) => (typeof s === "string" ? scrub(s.replace(/\s+/g, " ").trim()) : "");
// A name someone gave a PC or a task: as it is.
const cut = (s, n) => short(clean(s), n);
// A sentence of the app that sent the push.
const sentence = (p, s, n) => short(fullNames(clean(s), [clean(p.task_name), clean(p.pc_name)]), n);

// The phone's own words when a push has no title or body (PROTOCOL.md, Push). A "stopped" push with reason
// "quiet" is a PC that went quiet mid-run (it may be off or crashed).
function words(p) {
  const pc = cut(p.pc_name, 40) || "A PC";
  const task = cut(p.task_name, 80);
  const on = (s) => (task ? `${task}: ${s}` : s.charAt(0).toUpperCase() + s.slice(1));
  switch (p.kind) {
    case "finished":
      return [`${pc} finished`, on("done")];
    case "failed":
      return [`${pc}: a run stopped`, on("stopped on an error")];
    case "stopped":
      if (p.reason === "quiet") return [`${pc} went quiet`, on(`no word from ${pc} (it may be off or crashed)`)];
      return [`${pc}: a run stopped`, on("stopped")];
    case "test":
      return [`Test alert from ${pc}`, "Alerts work on this device."];
    case "needs_you":
      return [`${pc} needs you`, on("open Let Me Know to see why")];
    case "queue": // TabGod's QueFix: profiles that just got near the front of their queue
      return ["A profile is near the front", `QueFix on ${pc}`];
    default: // a kind this version doesn't know, or an unreadable push: say nothing it can't know
      return [p.pc_name ? `News from ${pc}` : "Let Me Know", on("open Let Me Know to see what's new")];
  }
}

// A went-quiet push with `since` (ISO 8601 UTC of the PC's last word): the body is made here, with that time on this
// device's own clock, whatever body was sent. null when it isn't one or `since` doesn't read as a time.
function quietBody(p) {
  if (p.kind !== "stopped" || p.reason !== "quiet" || typeof p.since !== "string") return null;
  const t = Date.parse(p.since);
  if (!Number.isFinite(t)) return null;
  const pc = cut(p.pc_name, 40) || "the PC";
  const task = cut(p.task_name, 80);
  const s = `no word from ${pc} since ${new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} (it may be off or crashed)`;
  return task ? `${task}: ${s}` : s.charAt(0).toUpperCase() + s.slice(1);
}

// What a push shows: { title, options }. Kept apart from the event so tests can check it.
function notice(p) {
  const [t, b] = words(p);
  const app = APP[p.app] ? p.app : p.kind === "queue" ? "tabgod" : "";
  const pc = typeof p.pc === "string" && /^[0-9A-Za-z_-]{1,64}$/.test(p.pc) ? p.pc : "";
  // A queue alert always opens the QueFix list, and keeps its own place on the lock screen (one per PC).
  const task = p.kind === "queue" ? "quefix" : typeof p.task === "string" ? p.task.slice(0, 64) : "";
  const tagTask = p.kind === "queue" ? "qf-near" : task;
  const at = Date.parse(p.at);
  const options = {
    body: quietBody(p) || sentence(p, p.body, 200) || b,
    tag: `${app || "app"}-${pc || "pc"}-${tagTask || p.kind || "task"}`,
    renotify: true,
    icon: "icons/icon-192.png",
    badge: "icons/badge-96.png", // one colour: Android draws only its shape in the status bar
    data: { app, pc, task, kind: typeof p.kind === "string" ? p.kind : "" },
  };
  if (Number.isFinite(at)) options.timestamp = options.data.at = at;
  const answers = Array.isArray(p.answers) ? [...new Set(p.answers)].filter((a) => ANSWER_LABELS[a]) : [];
  if (p.kind === "needs_you" && task && typeof p.question === "string" && /^q_[0-9A-Za-z_-]{4,40}$/.test(p.question) && answers.length) {
    options.actions = answerActions(answers, app, options.body); // the browser shows as many as it can
    options.data.question = p.question;
    options.data.answers = answers;
  }
  return { title: sentence(p, p.title, 80) || t, options };
}

// ---------- The alert history ----------
// Every alert is kept on this device (IndexedDB "lmk-alerts", store "alerts", key "id"), so a tap can open that
// alert's own page even when the run it was about has ended, the PC is off, or the app was closed. lib/alerts.mjs
// reads the same store; the newest KEEP_ALERTS are kept.
const ALERT_DB = "lmk-alerts";
const ALERT_STORE = "alerts";
const KEEP_ALERTS = 200;

// A sender's own id (so the same alert sent twice is kept once), else one made here.
function alertId(p) {
  if (typeof p.id === "string" && /^[0-9A-Za-z_-]{6,64}$/.test(p.id)) return p.id;
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// A link into the app that sent the alert: http(s) only, never a script or data link.
function safeUrl(u) {
  if (typeof u !== "string" || u.length > 500) return "";
  try {
    const x = new URL(u);
    return x.protocol === "https:" || x.protocol === "http:" ? x.href : "";
  } catch {
    return "";
  }
}

// What the alert's page shows: everything the push said, shaped and checked once here. Kept apart from the event so
// tests can check it.
function record(p, n, id, now) {
  const at = Date.parse(p.at);
  const d = n.options.data;
  return {
    id,
    got: now,
    at: Number.isFinite(at) ? at : null,
    app: d.app,
    pc: d.pc,
    pcName: cut(p.pc_name, 40),
    task: d.task,
    taskName: cut(p.task_name, 80),
    kind: d.kind,
    reason: p.reason === "quiet" ? "quiet" : "",
    title: n.title,
    body: n.options.body,
    todo: sentence(p, p.todo, 300),
    url: safeUrl(p.url),
    question: d.question || "",
    answers: d.answers || [],
    read: false,
  };
}

function openAlerts() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(ALERT_DB, 1);
    r.onupgradeneeded = () => {
      const s = r.result.createObjectStore(ALERT_STORE, { keyPath: "id" });
      s.createIndex("got", "got");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

// Keeps one alert and drops the oldest past KEEP_ALERTS. Never stops the alert being shown: a store that doesn't
// answer is waited for KEEP_MS at most.
const KEEP_MS = 2000;
async function keepAlert(rec) {
  if (typeof indexedDB !== "undefined") await inTime(storeAlert(rec));
}

// What `job` resolves to, or null when it takes longer than `ms`.
async function inTime(job, ms = KEEP_MS) {
  let timer;
  try {
    return await Promise.race([job, new Promise((resolve) => (timer = setTimeout(resolve, ms, null)))]);
  } finally {
    clearTimeout(timer);
  }
}

// The alert kept under that id, null when there is none.
async function keptAlert(id) {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await openAlerts();
    try {
      return await new Promise((resolve, reject) => {
        const g = db.transaction(ALERT_STORE, "readonly").objectStore(ALERT_STORE).get(id);
        g.onsuccess = () => resolve(g.result || null);
        g.onerror = () => reject(g.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

async function storeAlert(rec) {
  try {
    const db = await openAlerts();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(ALERT_STORE, "readwrite");
      const s = tx.objectStore(ALERT_STORE);
      const all = s.getAll();
      all.onsuccess = () => {
        // Numbered as they come: this device's clock can be put back. One sent twice stays as it is, read or not.
        const was = all.result.find((r) => r.id === rec.id);
        if (was) return;
        const kept = all.result.sort((a, b) => (a.no || 0) - (b.no || 0) || a.got - b.got);
        s.put({ ...rec, no: (kept.length ? kept[kept.length - 1].no || 0 : 0) + 1 });
        for (const old of kept.slice(0, Math.max(0, kept.length + 1 - KEEP_ALERTS))) s.delete(old.id);
      };
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error); // storage full ends in abort, with no error event
    });
    db.close();
  } catch {
    // storage full or blocked: the alert still shows
  }
}

// What is on the screen for that place (one per task) now, null when the browser can't say in time.
async function onScreen(tag) {
  if (!self.registration.getNotifications) return null;
  try {
    const all = await inTime(self.registration.getNotifications({ tag }), SHOW_MS);
    return all && all.filter((x) => x.tag === tag);
  } catch {
    return null;
  }
}

// Shows it whatever the browser thinks of the extras: one that refuses an option gets the words and the tap alone.
async function show(title, o) {
  try {
    await self.registration.showNotification(title, o);
  } catch {
    await self.registration.showNotification(title, { body: o.body, tag: o.tag, data: o.data });
  }
}

const SHOW_MS = 1000; // nothing holds an alert up longer than this before it is shown
// Safari takes the alerts away from an app that lets a few pushes go by without showing anything.
const mustShow = () => /AppleWebKit/.test(self.navigator?.userAgent || "") && !/Chrom|Edg|Android/.test(self.navigator.userAgent);

// Resolves to whether it says something new. `known`: the push has an id of its own, so it may be one from before.
async function showAlert(n, known) {
  const { tag, data } = n.options, now = Date.now();
  const [screen, was] = await Promise.all([onScreen(tag), known ? inTime(keptAlert(data.alert), SHOW_MS) : null]);
  const quiet = { renotify: false, silent: true };
  if (was) {
    // The sender didn't hear that it had come and sent it again: no second sound, and nothing at all once it was
    // swiped away or tapped. Another alert that has its place by now stays.
    if (screen && !screen.length && !mustShow()) return false;
    const other = (screen || []).find((x) => x.data && x.data.alert !== data.alert);
    if (!other) await show(n.title, { ...n.options, ...quiet });
    else {
      const again = { body: other.body, tag, icon: n.options.icon, badge: n.options.badge, data: other.data, ...quiet };
      if (other.data.at) again.timestamp = other.data.at;
      if (other.data.answers) again.actions = answerActions(other.data.answers, other.data.app, other.body);
      await show(other.title, again);
    }
    return false;
  }
  // Push services can be late, and hand alerts over in any order. One that is late by this device's clock too, with a
  // newer one about the same task on the screen, gets a place of its own beside that one, and says when it was sent: it
  // may also be news from a PC whose clock was put back. A time still to come is a wrong clock, and nothing to go by.
  if (data.at < now - LATE_MS && (screen || []).some((x) => x.data && x.data.at > data.at && x.data.at <= now + LATE_MS)) {
    const sent = new Date(data.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    await show(n.title, { ...n.options, ...quiet, tag: `${tag}-late`, body: `${n.options.body} (late, sent ${sent})` });
    return false;
  }
  await show(n.title, n.options);
  return true;
}

// Shown first; the history, the number and the open app come after it, none of them for longer than KEEP_MS.
async function onAlert(p) {
  const got = Date.now();
  let n;
  try {
    n = notice(p);
  } catch {
    n = notice((p = {})); // something in it that nobody should send
  }
  const id = alertId(p);
  n.options.data.alert = id;
  let news = true;
  try {
    news = await showAlert(n, id === p.id);
  } catch {
    await show(n.title, n.options).catch(() => {});
  }
  await Promise.all([keepAlert(record(p, n, id, got)), writeKept(ARRIVED_KEY, got), news && inTime(countNeeds(n))].map((x) => Promise.resolve(x).catch(() => {})));
  // An open app refreshes at once instead of at its next poll, and knows that this one has come.
  const d = n.options.data;
  for (const w of (await inTime(windows())) || []) w.postMessage({ type: "refresh", kind: d.kind, app: d.app, pc: d.pc, at: got });
}

// One alert after the other: two that come together are about the same screen, history and number.
let alertLine = Promise.resolve();
self.addEventListener("push", (event) => {
  const p = readPush(event);
  alertLine = inTime(alertLine, 5000).then(() => onAlert(p)).catch(() => {});
  event.waitUntil(alertLine);
});

// When the last alert came (Settings shows it): kept beside the PCs' addresses, so clearing the history leaves it.
const ARRIVED_KEY = "arrived";

// ---------- The number on the app's icon ----------
// How many tasks need the person, also when it changes with the app closed. The app keeps what it sees (store.saveNeeds,
// beside the PCs' addresses below), and each alert since then adds its task or takes it off.
const NEEDS_KEY = "needs";
const LATE_MS = 120_000; // an alert this much older than the app's own look says nothing new (the PC's clock can be a little off)

// The tasks that need the person after this alert: { at, tasks }, or null when it changes nothing.
function needsAfter(kept, d, now) {
  const needs = kept && kept.tasks && typeof kept.tasks === "object" ? kept : { at: 0, tasks: {} };
  if (!d.task || (d.at || now) < needs.at - LATE_MS) return null;
  const k = `${d.app}|${d.pc}|${d.task}`;
  const tasks = { ...needs.tasks };
  if (d.kind === "needs_you") tasks[k] = true;
  else if (["finished", "failed", "stopped"].includes(d.kind)) delete tasks[k];
  else return null;
  return { at: needs.at, tasks };
}

async function countNeeds(n) {
  if (!self.navigator?.setAppBadge) return;
  try {
    const needs = needsAfter(await readKept(NEEDS_KEY), n.options.data, Date.now());
    if (!needs) return;
    await writeKept(NEEDS_KEY, needs);
    const count = Object.keys(needs.tasks).length;
    await (count ? self.navigator.setAppBadge(count) : self.navigator.clearAppBadge());
  } catch {
    // no store or no number here: the app sets it when it is opened
  }
}

// Tapping an alert opens that alert's own page (./?alert=<id>, with the PC and task too): an open window is told by
// message, else a new one opens. One of its answer buttons opens the task instead and adds the answer
// (&q=..&answer=..), which the app sends to the PC once and shows what came of it on that task's page.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const d = event.notification.data || {};
  const reply = d.question && Array.isArray(d.answers) && d.answers.includes(event.action) ? event.action : "";
  const alert = typeof d.alert === "string" ? d.alert : "";
  const target = new URL("./", self.location);
  if (alert) target.searchParams.set("alert", alert);
  if (d.pc) {
    target.searchParams.set("pc", d.pc);
    if (d.app) target.searchParams.set("app", d.app);
    if (d.task) target.searchParams.set("task", d.task);
    if (reply) {
      target.searchParams.set("q", d.question);
      target.searchParams.set("answer", reply);
    }
  }
  event.waitUntil(
    (async () => {
      for (const w of await windows()) {
        try {
          await w.focus();
        } catch {
          continue; // this one can't come to the front
        }
        if (d.pc || alert) {
          const m = { type: "open", pc: d.pc || "", app: d.app || "", task: d.task || "" };
          if (alert) m.alert = alert;
          if (reply) Object.assign(m, { question: d.question, answer: reply });
          await handOver(w, m);
        }
        return;
      }
      await self.clients.openWindow(target.href);
    })(),
  );
});

// An open window can be reloading for an update the moment it is told, and a message to it is then lost. So the tap is
// also kept (the app's store, "tap") until a page says it has it, by taking it out; one that opens reads it.
const TAP_KEY = "tap";
const TAP_AGAIN_MS = 1500;

async function handOver(w, m) {
  const tap = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  if (!(await writeKept(TAP_KEY, { ...m, tap, at: Date.now() }))) return w.postMessage(m); // no store: the message alone
  w.postMessage({ ...m, tap });
  for (let tries = 0; tries < 2; tries++) {
    await new Promise((r) => setTimeout(r, TAP_AGAIN_MS));
    if ((await readKept(TAP_KEY))?.tap !== tap) return;
    // (another name the second time: a window still on an older version must not open it once more)
    (await windows())[0]?.postMessage({ ...m, type: "open-again", tap });
  }
}

// ---------- A new push address ----------
// The browser can give this device another push address by itself. Every PC sends to the old one, where nothing arrives,
// until it is told: done here at once, also with the app closed. The app keeps the list this needs (store.saveBook:
// { key: the alert key, pcs: [{ url, token, endpoint: the address that PC has }] }), as a worker can't read
// localStorage. The app does the same when it opens; telling a PC twice does no harm.
const BOOK_DB = "lmk-push";
const BOOK_STORE = "book";
const BOOK_KEY = "pcs";
const TELL_GAPS = [0, 3000, 12_000]; // a phone's Tailscale can need a moment to wake up
const TELL_TAG = "push-address";

// One value of that store; null when it isn't there or the store doesn't work.
const readKept = (key) => inTime(inBook("readonly", (s) => s.get(key)));
const writeKept = (key, value) => inTime(inBook("readwrite", (s) => s.put(value, key)));
const readBook = () => readKept(BOOK_KEY);

function inBook(mode, fn) {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    const r = indexedDB.open(BOOK_DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(BOOK_STORE);
    r.onerror = () => resolve(null);
    r.onsuccess = () => {
      const done = (v) => {
        r.result.close();
        resolve(v);
      };
      try {
        const g = fn(r.result.transaction(BOOK_STORE, mode).objectStore(BOOK_STORE));
        g.onsuccess = () => done(g.result || null);
        g.onerror = () => done(null);
      } catch {
        done(null);
      }
    };
  });
}

const keyBytes = (key) => Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

// True when that PC needs no other try: it has the address, or said no (a removed device, another key), which is for the app.
async function tellPc(pc, body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 7000);
  try {
    const res = await fetch(`${pc.url}/v1/devices/me`, { method: "PUT", headers: { Authorization: `Bearer ${pc.token}`, "Content-Type": "application/json" },
      body, signal: ctl.signal, cache: "no-store", credentials: "omit", mode: "cors" });
    return res.status < 500;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// Gives every PC this device's address as it is now. Resolves to how many PCs couldn't be told.
async function tellPcs(fresh = null) {
  const book = await readBook();
  if (!book || !book.key || !book.pcs.length) return 0;
  const manager = self.registration.pushManager;
  const sub = fresh || (await manager.getSubscription()) || (await manager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(book.key) }));
  const body = JSON.stringify({ push: sub.toJSON(), vapid_public_key: book.key });
  let left = book.pcs.filter((pc) => pc.endpoint !== sub.endpoint);
  for (const gap of TELL_GAPS) {
    if (!left.length) break;
    if (gap) await new Promise((r) => setTimeout(r, gap));
    const done = await Promise.all(left.map((pc) => tellPc(pc, body)));
    left = left.filter((_, i) => !done[i]);
  }
  return left.length;
}

self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      let left = 0;
      try {
        left = await tellPcs(event.newSubscription || null);
      } catch {
        // not allowed to subscribe here: the app does it, or shows Turn on alerts
      }
      for (const w of await windows()) w.postMessage({ type: "address" });
      // Where the browser can (Android and desktop Chrome or Edge), it wakes this worker again when the network is back.
      if (left && self.registration.sync) await self.registration.sync.register(TELL_TAG).catch(() => {});
    })(),
  );
});

self.addEventListener("sync", (event) => {
  if (event.tag !== TELL_TAG) return;
  event.waitUntil(tellPcs().then((left) => {
    if (left) throw new Error(`${left} not told yet`); // the browser tries again later
  }));
});
