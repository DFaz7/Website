// Let Me Know: the status of SMU, TabGod and AnyPhone on each paired PC, and alerts when one needs you.
import * as alerts from "./lib/alerts.mjs";
import * as api from "./lib/api.mjs";
import * as nav from "./lib/nav.mjs";
import * as network from "./lib/network.mjs";
import * as push from "./lib/push.mjs";
import * as report from "./lib/report.mjs";
import * as setup from "./lib/setup.mjs";
import * as store from "./lib/store.mjs";
import * as tokens from "./lib/tokens.mjs";
import * as updatingCard from "./lib/updating.mjs";
import * as whatsNew from "./lib/whatsnew.mjs";
import { LABELS, answerFromParams, answerView, questionKind, resultOf } from "./lib/answer.mjs";
import { patchChildren, patchInto, patchKeyed } from "./lib/patch.mjs";
import { startScan } from "./lib/scan.mjs";
import {
  APP_NAMES, GROUP_LABELS, QUEFIX_TASK, agoText, appFromUrl, appNote, buildGroups, clockOff, codeAsTyped, endedSince, guessDeviceName, keepCleared, kindInAlert, linkName, linkSum, nameInLink, needsYouCount,
  normalizeAddress, normalizeCode, normalizeStatus, outOfOrderRows, pairText, parsePairing, perPersonText, profileWord, quefixLine, quefixSort, quefixState, quefixWaits,
  quefixSum, quefixTags, reachText, rowTime, scanGaps, sortText, tailnetSuffix, taskState, whatToDo, whatsWrong, whenText,
} from "./lib/status.mjs";

export const VERSION = "2.10.1";
const POLL_MS = 10_000;
const RESYNC_MS = 60_000; // a PC that missed the alert subscription is offered it again at most this often

const $ = (id) => document.getElementById(id);
let state = store.load();
let kept = JSON.parse(JSON.stringify(state)); // the list as this window last read or saved it, and the very text (persist)
let keptText = store.savedText();
if (!state.deviceName) state.deviceName = guessDeviceName(navigator.userAgent, navigator.maxTouchPoints || 0);
if (state.theme !== "light") state.theme = "dark";
if (!network.validPhoneId(state.phoneId)) state.phoneId = network.makePhoneId(); // made once, kept (init saves it)
const live = new Map(); // pc key -> { status, fetchedAt, okAt, error, fresh }, and for QueFix { off, offAt, gaps } (askClock)
let pollTimer = 0;
let scanner = null;
let swReg = null;
let swReady = null; // resolves to the registration (or null) once the worker is set up
let updater = null; // lib/updating.mjs createUpdater, once the worker is registered
let asked = false; // every PC has been asked once since the app opened
let rowsById = new Map(); // task row id -> row, for the countdowns between refreshes
let otherKeys = new Set(); // PCs whose alert key isn't this device's (their alerts can't reach it)
let reachWhy = new Map(); // pc key -> why it can't be reached (lib/setup.mjs reachCauses), once /v1/hello has said
let saidOnce = new Set(); // reasons already said on a card in this drawing of the list
let cleared = store.loadCleared(); // stopped-mid-run warnings cleared on this device: pc key -> that drop's okAt
const whyOpen = new Set(); // pc keys whose "Why?" under Offline is open (the list is redrawn every refresh)
const SETTING_UP_MS = 10 * 60_000; // a PC paired this recently that doesn't answer says why openly, as during setup
let lastNeeds = 0;
// From these widths on two, three, four and five columns of cards (app.css).
const [wide, ...wider] = [760, 1400, 1900, 3000].map((w) => matchMedia(`(min-width: ${w}px)`));
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const sent = new Map(); // "<pc key>/<task id>" -> the last answer sent for that task: { question, answer, state, text }

// Whether this is the app on the Home Screen, not a page in a browser.
const onHomeScreen = () => navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;

// Alerts
const supported = push.support({
  ua: navigator.userAgent,
  touchPoints: navigator.maxTouchPoints || 0,
  standalone: onHomeScreen(),
  hasPush: "serviceWorker" in navigator && "PushManager" in window && "Notification" in window,
});
let alertsNow = "nopc"; // push.alertsState
let alertsKnown = false; // the browser has said whether this device has a push address
let alertError = ""; // "subscribe" when the browser refused, "network" without internet
let keysMoved = false; // a PC's /v1/status named another alert key: alerts are set up again after the refresh
let keyChangedOn = ""; // the PC whose new key changed this device's alert key (it needs a Turn on alerts tap)
let knownEndpoint = "";
let lastSync = 0;
let syncing = null;

// What the PCs said last time, so the list shows at once on open.
for (const [key, v] of Object.entries(store.loadLast())) {
  if (v && v.status && Array.isArray(v.status.tasks) && v.status.device && state.pcs.some((p) => p.key === key)) {
    live.set(key, { status: v.status, fetchedAt: v.okAt || 0, okAt: v.okAt || 0, error: "", fresh: false, off: v.off });
  }
}

let unsaved = false; // the last save was refused (storage full or blocked): what is here is newer than what is kept
function persist() {
  if (store.savedText() !== keptText) {
    const saved = store.loadSaved(); // another window saved since: what it changed is kept too, and drawn after this
    if (saved) {
      state = store.join(kept, state, saved);
      setTimeout(drawAdopted, 0);
    }
  }
  return write();
}

function write() {
  unsaved = !store.save(state);
  if (!unsaved) {
    kept = state;
    keptText = store.savedText();
  }
  keepBook();
  return !unsaved;
}

// How long ago a moment of this device's own was: for ever, when it seems still to come (a phone's clock can be put back).
const since = (t) => (Date.now() < t ? Infinity : Date.now() - t);
// A moment that has been, 0 for one that seems still to come.
const past = (t) => (t > 0 && t <= Date.now() ? t : 0);

// What the service worker needs to tell the PCs of a new push address while the app is closed.
let bookKept = "";
function keepBook() {
  const key = push.alertKey(state.pcs);
  const book = { key, pcs: state.pcs.filter((p) => p.vapid && push.keysEqual(p.vapid, key))
    .map((p) => ({ url: p.url, token: p.token, endpoint: p.pushEndpoint || "" })) };
  const text = JSON.stringify(book);
  if (text === bookKept) return;
  bookKept = text;
  store.saveBook(book).then((ok) => {
    if (!ok && bookKept === text) bookKept = ""; // tried again at the next save or opening
  });
}

// Another window of the app (a browser tab beside the installed app) keeps the same list. What it saved is taken over
// here, so this window never writes an older list, or a token replaced since, over it. A window that still runs a
// version before 2.8.0 does write its older list: what that lost is put back (store.join).
function adoptSaved() {
  const text = store.savedText();
  if (text === keptText) return;
  const saved = store.loadSaved();
  if (!saved) return;
  state = store.join(kept, state, saved);
  if (JSON.stringify(state) === JSON.stringify(saved)) {
    kept = state;
    keptText = text;
    keepBook();
  } else write();
  drawAdopted();
}

function forgetRemoved() {
  for (const key of [...live.keys()]) if (!state.pcs.some((p) => p.key === key)) live.delete(key);
}

function drawAdopted() {
  forgetRemoved();
  applyTheme();
  render();
  if (!$("settings").hidden) renderPcList();
  refreshAlerts();
  if (document.hidden || !state.pcs.length) return;
  if (pollTimer) refresh(true);
  else startPolling();
}

function persistLast() {
  const last = {};
  for (const pc of state.pcs) {
    const l = live.get(pc.key);
    if (l && l.status && l.okAt) last[pc.key] = { status: l.status, okAt: l.okAt, off: l.off };
  }
  store.saveLast(last);
}

// DOM helper: text only, never HTML from a PC.
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

// Text is written only when it changed: writing the same again makes the browser lay the page out again.
function setText(n, text) {
  if (n.textContent !== text) n.textContent = text;
}

// An app's name stays on one line in the narrow boxes.
const whole = (text) => String(text).replace(/Sign Me Up/g, "Sign\u00a0Me\u00a0Up").replace(/Let Me Know/g, "Let\u00a0Me\u00a0Know");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let working = 0; // jobs the person started that a reload would cut short
function holding(job) {
  working++;
  return job.finally(() => working--);
}

// Runs a button's job once, with the button saying what it does meanwhile; a second press while it runs does nothing.
async function busy(b, text, job) {
  if (b.disabled) return;
  const was = b.textContent;
  b.disabled = true;
  b.setAttribute("aria-busy", "true");
  b.textContent = text;
  try {
    await holding(job());
  } finally {
    b.disabled = false;
    b.removeAttribute("aria-busy");
    b.textContent = was;
  }
}

function button(text, cls, onClick) {
  const b = el("button", cls, text);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

function svg(paths, cls) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("aria-hidden", "true");
  if (cls) s.setAttribute("class", cls);
  for (const d of paths) {
    const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p.setAttribute("d", d);
    s.append(p);
  }
  return s;
}

function pcName(pc) {
  const l = live.get(pc.key);
  return (l && l.status && l.status.device.name) || pc.name || pc.url.replace(/^https?:\/\//, "").split(".")[0];
}

// A PC's address, which may break after its dots and dashes and before its port, never in the middle of a word.
function addressText(url) {
  const s = el("span", "sub");
  for (const part of url.replace(/^https?:\/\//, "").match(/[^.:-]*[.-]|:?[^.:-]+/g) || []) {
    if (s.childNodes.length) s.append(el("wbr"));
    s.append(part);
  }
  return s;
}

// "this iPhone", "this iPad", "this Android phone" or "this device".
function hereWords() {
  const device = guessDeviceName(navigator.userAgent, navigator.maxTouchPoints || 0);
  return device === "This device" ? "this device" : `this ${device}`;
}

// The focus frame shows from the first key on (app.css). The focus itself goes where the app moves it, seen or not.
addEventListener("keydown", (e) => {
  if (!["Shift", "Control", "Alt", "Meta"].includes(e.key)) document.documentElement.classList.add("keys");
}, true);

// ---------- A double tap ----------
// A button that closes, opens or moves something leaves another one under the finger, and the second tap of a double tap
// would press that. So a tap within half a second of the last one, at the same place, counts only for the same button.
// A tap at another place counts at once, and so does a press without a place (a keyboard, a screen reader).
const DOUBLE_MS = 500, DOUBLE_PX = 30;
let tapped = null; // the last tap that counted: { at, x, y, on, id }, on: the button it pressed, or null
function setupDoubleTap() {
  document.addEventListener("click", (e) => {
    if (!e.detail) return;
    const on = e.target.closest('button, a[href], summary, [role="button"]');
    const id = on ? on.id + JSON.stringify({ ...on.dataset }) : ""; // (a node that was changed in place is another button)
    const was = tapped;
    const same = !!was && id === was.id && (on === was.on || id !== "{}"); // (a list drawn anew has new nodes)
    if (on && was && was.on && !same && e.timeStamp - was.at < DOUBLE_MS && Math.hypot(e.clientX - was.x, e.clientY - was.y) < DOUBLE_PX) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    tapped = { at: e.timeStamp, x: e.clientX, y: e.clientY, on, id };
  }, true);
}

// ---------- Theme ----------

function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute("content", state.theme === "light" ? "#f2f2f6" : "#0b0c0f");
  for (const b of document.querySelectorAll("[data-theme-pick]")) {
    b.setAttribute("aria-pressed", String(b.dataset.themePick === state.theme));
  }
}

// ---------- Home ----------

const GLYPH = {
  smu: ["M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1z", "M14.5 6.5l3 3"],
  tabgod: ["M3 9.5A2.5 2.5 0 0 1 5.5 7h13A2.5 2.5 0 0 1 21 9.5v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z",
    "M3 12h18M8 7V5.5A1.5 1.5 0 0 1 9.5 4h5A1.5 1.5 0 0 1 16 5.5V7"],
  // AnyPhone's mark in line form: a phone with another fanned out behind it.
  anyphone: ["M11 4h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z", "M12.5 17h2",
    "M6.6 6.5 4.4 16.6a2 2 0 0 0 1.5 2.4l1.1.2"],
};
const PC_GLYPH = ["M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 14.5z",
  "M9 20h6M12 16v4"];
const PHONE_GLYPH = ["M9 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z", "M11 18h2"];
const CHEVRON = ["M9 5l7 7-7 7"];
const BELL = ["M6 9a6 6 0 1 1 12 0c0 4.5 1.8 6.3 2.5 7H3.5C4.2 15.3 6 13.5 6 9z", "M10 19.5a2 2 0 0 0 4 0"];
const CHECK = ["M5 12.5l4.5 4.5L19 7.5"];
const UP = ["M12 19V5", "M6 11l6-6 6 6"];
const QUEUE = ["M5 7h14M5 12h14M5 17h8"];
const SHARE = ["M12 3v12", "M8 7l4-4 4 4", "M6 11H5v9h14v-9h-1"];

// The app's badge: its own colour and glyph, so SMU, TabGod and AnyPhone tell apart at a glance.
function appBadge(app) {
  const b = el("span", `app-badge app-${APP_NAMES[app] ? app : "other"}`);
  b.append(svg(GLYPH[app] || []), el("span", null, APP_NAMES[app] || "App"));
  return b;
}

// An answer this old is what the PC said last, not what it does now (the PCs are asked every 10 s while the app is
// looked at): after a phone's sleep the list says "Checking…" until they have answered again.
const STALE_MS = 60_000;
const isFresh = (l) => !!l && !!l.fresh && since(l.okAt) < STALE_MS;

// Which PC an app is on: the PC's own id. Two PCs made from one disk image have the same: told apart by their names on
// the network then.
function machineOf(pc) {
  const twins = !!pc.pc && state.pcs.some((a) => a.pc === pc.pc && state.pcs.some((b) => b !== a && b.pc === a.pc && b.app === a.app));
  return twins ? `${pc.pc}@${pc.url.replace(/^https?:\/\//, "").split(/[.:]/)[0]}` : pc.pc;
}

function entries() {
  return state.pcs.map((pc) => {
    const l = live.get(pc.key) || {};
    return {
      key: pc.key, app: pc.app, pcId: machineOf(pc) || (l.status && l.status.device.id) || "", device: pcName(pc),
      status: l.status || null, error: l.error || "", fetchedAt: l.fetchedAt || 0, okAt: l.okAt || 0, fresh: isFresh(l), away: awayHere(pc),
    };
  });
}

// The list's nodes carry no listeners of their own (setupList): a refresh changes them in place (lib/patch.mjs), so
// a press, the keyboard's place and an open "Why?" outlive it.
function rowButton(node) {
  node.tabIndex = 0;
  node.setAttribute("role", "button");
}

// A screen reader reads `node` by its name, then what `parts` say (a button's own content is not read out).
function describedBy(node, id, ...parts) {
  const ids = parts.map((n, i) => (n.id = `d${i}-${id.replace(/[^\w-]/g, "_")}`));
  node.setAttribute("aria-describedby", ids.join(" "));
}

function fillTime(row, r, now) {
  const t = rowTime(r.task, now, r.fetchedAt);
  const left = row.querySelector("[data-left]");
  setText(left, t.left);
  left.classList.toggle("learning", r.task.learned === false);
  setText(row.querySelector("[data-by]"), t.by);
}

// done / failed / left as one bar: done in green, failed in red, the rest still to do.
function progressBar(t) {
  const bar = el("div", "bar-track");
  bar.setAttribute("aria-hidden", "true");
  const total = (t.done || 0) + (t.failed || 0) + (t.left || 0);
  if (total) {
    const done = el("span", "bar-done");
    done.style.width = `${(100 * (t.done || 0)) / total}%`;
    const failed = el("span", "bar-failed");
    failed.style.width = `${(100 * (t.failed || 0)) / total}%`;
    bar.append(done, failed);
  }
  return bar;
}

function taskRow(r) {
  const t = r.task;
  const row = el("div", `task${t.needsYou ? " needs-row" : ""}${r.stale ? " stale" : ""}`);
  row.dataset.row = r.id;
  row.setAttribute("aria-label", `${APP_NAMES[r.app] || "App"} on ${r.device}, ${t.name}`
    + `${t.needsYou ? `, needs you: ${t.reason || "open the app on the PC"}` : ""}. Show details`);
  rowButton(row);
  const top = el("div", "task-top");
  const time = el("span", "task-left");
  time.dataset.left = "1";
  const words = el("div", "task-words"); // the time stays beside the name's first line
  words.append(el("span", "task-name", t.name), time);
  top.append(words, svg(CHEVRON, "chev"));
  const nums = el("div", "task-nums");
  for (const [v, label, bad] of [[t.done, "done"], [t.failed, "failed", true], [t.left, "left"]]) {
    const s = el("span", bad && v ? "bad" : null);
    s.append(el("b", null, v == null ? "–" : String(v)), document.createTextNode(` ${label}`));
    nums.append(s);
  }
  const by = el("span", "task-by");
  by.dataset.by = "1";
  nums.append(by);
  describedBy(row, r.id, time, nums);
  row.append(top, progressBar(t), nums);
  if (t.needsYou) {
    const n = el("div", "needs");
    const txt = el("div", "needs-text");
    txt.append(el("b", null, whole(t.reason || "It needs you")), el("span", null, whole(whatToDo(r.app, t, r.device))));
    n.append(txt);
    row.append(n);
  }
  fillTime(row, r, Date.now());
  return row;
}

// Offline and nothing going is normal (the PC is off, asleep or on another network): a quiet "Offline" line, and
// the reason only behind it, for whoever looks. Tapping the line opens it.
function whyBox(a, note, hint) {
  const box = el("details", "app-why");
  box.open = whyOpen.has(a.key);
  box.dataset.why = a.key;
  const sum = el("summary", "app-note", note);
  sum.append(el("span", "why-more", "Why?"));
  box.append(sum, el("p", "app-hint", hint), reportButton("reach", a.key));
  return box;
}

// Under "can't send alerts here", wherever it stands: why, and what to do, behind a tap. `pcs`: those PCs' apps.
const keyWhyText = (pcs) => setup.keyWhy(pcs.map((p) => ({ name: pcName(p), mine: p.mine })));

function keyWhyBox(pcs, id) {
  const box = el("details", "app-why key-why");
  box.open = whyOpen.has(id);
  box.dataset.why = id;
  const sum = el("summary");
  sum.append(el("span", "why-more", "Why?"));
  box.append(sum, el("p", "app-hint", keyWhyText(pcs)));
  return box;
}

// Just paired: still setting up, so a PC that doesn't answer says why openly, as the Add a PC steps do.
function settingUp(key, now) {
  const pc = state.pcs.find((p) => p.key === key);
  return !!pc && typeof pc.pairedAt === "number" && since(pc.pairedAt) < SETTING_UP_MS;
}

function appSection(g, a, now) {
  const sec = el("div", "app-sec");
  const line = el("div", "app-line");
  line.append(appBadge(a.app));
  const away = a.state === "dropped" && a.away; // (its rows stay, greyed: what it said last)
  const problem = (a.state === "dropped" && !away) || a.state === "error" || a.state === "token";
  const why = a.state === "dropped" || a.state === "offline" ? reachWhy.get(a.key) : "";
  const hint = setup.reachHint(why, { device: g.name, app: a.app, here: hereWords() });
  const note = appNote(a, g.name, now, g.state === "dropped").replace(/last seen .*/i, (m) => m.replace(/ /g, "\u00a0")); // (on one line)
  if (a.state === "offline" && !settingUp(a.key, now)) line.append(whyBox(a, note, hint));
  else if ((!a.rows.length && !a.qfTask) || problem || away) line.append(el("span", problem ? "app-note warn" : "app-note", note));
  sec.append(line);
  // Stopped answering mid-run, or just paired and not answering: why, in a line under the app, once the PCs'
  // /v1/hello has said. No network or Tailscale off here is the same for every PC: said once, on the first card.
  const open = a.state === "dropped" || (a.state === "offline" && settingUp(a.key, now));
  if (open && !(["network", "none"].includes(why) && saidOnce.has(why))) {
    saidOnce.add(why);
    sec.append(el("p", "app-hint", hint));
    if (a.state === "offline") sec.append(reportButton("reach", a.key));
  }
  if (a.state === "error") sec.append(reportButton("reach", a.key));
  if (a.state === "token") sec.append(el("p", "app-hint", `${g.name} answers, but no longer knows this device. ${setup.pairWhere(g.name, a.app)} After that, tap Pair again here.`));
  if (a === g.apps.find((x) => otherKeys.has(x.key))) { // (once for the PC)
    sec.append(el("p", "app-hint warn", setup.keyWarning(g.name)), keyWhyBox(state.pcs.filter((p) => p.key === a.key), `alerts ${g.id}`));
  }
  if (a.state === "token") sec.append(addButton("Pair again", "btn small ghost fit"));
  for (const r of a.rows) {
    rowsById.set(r.id, r);
    sec.append(taskRow(r));
  }
  if (a.quefix || a.qfTask) sec.append(quefixRow(a, now));
  return sec;
}

// How that PC's QueFix reading stands now (lib/status.mjs quefixState).
function quefixNow(key, q, now) {
  const l = live.get(key) || {};
  // A PC that doesn't answer can't say its time either: what is kept from before goes by the clocks as they are.
  const off = l.off ?? (l.error ? clockOff(null, now, now, q.scannedAt) : null);
  const failing = !!l.status && l.status.tasks.some((t) => t.id === QUEFIX_TASK && t.needsYou);
  return quefixState(q, { answers: isFresh(l) && !l.error, off, gaps: l.gaps, now, failing });
}

// What its colours go by.
const stands = (st) => (st.live ? "live" : st.waiting ? "waiting" : "old");

// What is old is grey: a colour is for what is so now. (A reading that waits for the next scan has plain pills, and is not greyed.)
// `jump`: on QueFix's own page each one is a button to the part it speaks of (setupQuefix).
function quefixPills(q, old, jump = false) {
  return quefixTags(q).map((t) => {
    const pill = el("span", `pill ${old ? "" : t.look}`.trim(), t.text);
    if (!jump || !t.part) return pill;
    const b = el("button", "qf-jump");
    b.type = "button";
    b.dataset.jump = t.part;
    b.append(pill);
    return b;
  });
}

// TabGod's QueFix line: live or how old, how many windows, who is near the front, in order or not. Opens the list.
function quefixRow(a, now) {
  const q = a.quefix, st = q && quefixNow(a.key, q, now);
  const why = a.state === "ok" && a.qfTask && a.qfTask.task.needsYou ? a.qfTask.task.reason || "It needs you" : "";
  const old = a.state !== "ok" || (!!st && st.old);
  const look = why || (q && q.order === "out") ? "bad" : q && q.nearCount ? "near" : "ok";
  const waits = !why && !!st && st.waiting;
  const row = el("div", `quefix-row${old ? " stale" : ""}${why ? " needs-row" : waits ? "" : look === "bad" ? " warn-row" : look === "near" ? " near-row" : ""}`);
  row.dataset.qf = a.key;
  rowButton(row);
  const mark = el("span", `qf-mark ${waits ? "waits" : look}`, look === "bad" ? "!" : null);
  if (look !== "bad") mark.append(svg(look === "near" ? UP : q && q.order === "in" ? CHECK : QUEUE));
  mark.setAttribute("aria-hidden", "true");
  const txt = el("div", "qf-text"), tags = el("div", "qf-tags");
  const line = q ? quefixLine(q, st.live) : a.state === "ok" ? "QueFix live" : "QueFix";
  const ago = el("span", "qf-ago", q ? st.text.replace(/^Live · /, "") : "No scan has ended yet");
  if (q) {
    ago.dataset.scanned = a.key;
    ago.dataset.stands = stands(st);
    tags.append(...quefixPills(q, old || waits));
  }
  tags.append(ago);
  txt.append(el("span", "qf-line", line), tags);
  if (why) txt.append(el("span", "qf-why", why));
  row.setAttribute("aria-label", `${line}${why ? `, needs you: ${why}` : ""}. Show the windows`);
  describedBy(row, `qf-${a.key}`, tags);
  row.append(mark, txt, svg(CHEVRON, "chev"));
  return row;
}

const CHIP = { needs: "red", dropped: "warn", running: "on", offline: "", token: "warn", error: "warn", connecting: "",
  idle: "" };
const CROSS = ["M6 6l12 12M18 6L6 18"];

function addButton(text, cls) {
  const b = el("button", cls, text);
  b.type = "button";
  b.dataset.add = "";
  return b;
}

function pcCard(g, now) {
  const card = el("section", `card pc pc-${g.state}`);
  card.dataset.group = g.id;
  const head = el("header", "pc-head");
  const icon = el("span", "pc-icon");
  icon.append(svg(PC_GLYPH));
  const name = el("h2", "pc-name", g.name || "PC");
  const label = g.state === "needs" && g.needs > 1 ? `${g.needs} need you` : GROUP_LABELS[g.state];
  const words = el("div", "pc-words");
  words.append(name, el("span", `pill ${CHIP[g.state]}`.trim(), label));
  head.append(icon, words);
  // A PC that stopped answering mid-run: its warning can be cleared here, until it comes back and drops again.
  if (g.drops.length) {
    const x = el("button", "icon-btn clear-x");
    x.type = "button";
    x.dataset.clear = g.id;
    dropsOf.set(g.id, g.drops);
    x.setAttribute("aria-label", `Clear the warning for ${g.name || "this PC"}`);
    x.append(svg(CROSS));
    head.append(x);
  }
  card.setAttribute("aria-label", `${g.name}: ${label}`);
  card.append(head);
  const apps = el("div", "pc-apps"); // (side by side where the card is wide)
  for (const a of g.apps) apps.append(appSection(g, a, now));
  card.append(apps);
  return card;
}

// Clears stopped-mid-run warnings on this device: each is kept as its app's last answer time, so the same drop stays
// cleared and the next one (after the PC has answered again) shows.
function clearDrops(drops) {
  for (const [key, okAt] of drops) cleared[key] = okAt;
  store.saveCleared(cleared);
  holdFocus($("home"), renderList, () => $("list").querySelector("[role=button], summary, button"));
  $("announce").textContent = drops.length === 1 ? "Warning cleared" : "Warnings cleared";
}

function clearAllDrops() {
  clearDrops(buildGroups(entries(), Date.now(), cleared).flatMap((g) => g.drops));
}

// The cleared warnings whose PC answered since (or was removed) are forgotten, so its next drop shows again.
function pruneCleared() {
  const all = entries(), keep = keepCleared(cleared, all);
  // One whose runs ended, as alerts said, didn't stop in the middle of them: no warning to begin with.
  for (const e of all) if (e.error === "offline" && keep[e.key] == null && endedSince(e, state.pcs.find((p) => p.key === e.key).pc, alertsKept)) keep[e.key] = e.okAt;
  if (JSON.stringify(keep) !== JSON.stringify(cleared)) {
    cleared = keep;
    store.saveCleared(cleared);
  }
}

// The addresses of the links to other sites, all kept in lib/setup.mjs.
function setLinks(root) {
  const links = { tailscale: setup.TAILSCALE_DOWNLOAD, dns: setup.TAILSCALE_DNS, help: setup.HELP, terms: setup.TERMS };
  for (const a of root.querySelectorAll("[data-link]")) a.href = links[a.dataset.link];
}

// The first-run card: Tailscale on the PC and here with the same account, then pair. In an iPhone/iPad Safari tab
// only the Home Screen steps above it show, so nobody pairs in the tab (which keeps its own list and gets no alerts).
function emptyState() {
  const node = $("empty-tpl").content.cloneNode(true);
  setLinks(node);
  const device = guessDeviceName(navigator.userAgent, navigator.maxTouchPoints || 0);
  node.querySelector("[data-here]").textContent = device === "This device" ? "device" : device;
  const install = supported === "install";
  for (const n of node.querySelectorAll("[data-setup]")) if (install) n.hidden = true;
  return node;
}

let cardNodes = new Map(); // PC card id -> its node on the page
let listOrder = ""; // the cards' order and columns as drawn: while it holds, each card is changed in place
let listDue = false; // the list changed while another screen was open: drawn when it is back (show)
let dropsOf = new Map(); // PC card id -> the drops its cross clears
let pressing = false; // a finger or button is down on the list: its cards don't move from under it
let drawAfterPress = false;

// A control of the list, as something that finds the same one in a new drawing: { attr, value }, or null.
function listControl(n) {
  const holder = n && $("list").contains(n) ? n.closest("[data-row], [data-qf], [data-clear], [data-add], [data-why]") : null;
  const attr = holder && ["row", "qf", "clear", "add", "why"].find((k) => k in holder.dataset);
  return attr ? { attr, value: holder.dataset[attr] } : null;
}
const sameControl = (a, b) => !!a && !!b && a.attr === b.attr && a.value === b.value;
const listFocus = () => listControl(document.activeElement); // where the keyboard is in the list

// Draws `box` anew. A control that had the keyboard and is gone, or is another one now, hands it on: to the same one
// in the new drawing (`next`), else to the screen's Back button.
const PLACE = ["answer", "go", "alert"];
function holdFocus(box, draw, next = null) {
  const had = document.activeElement;
  const inside = !!had && had !== document.body && box.contains(had);
  const attr = inside && PLACE.find((k) => k in had.dataset), value = attr && had.dataset[attr];
  draw();
  if (!inside || (had.isConnected && !had.closest("[hidden]") && (!attr || had.dataset[attr] === value))) return;
  const twin = attr && [...box.querySelectorAll(`[data-${attr}]`)].find((n) => n.dataset[attr] === value);
  (twin || next?.() || box.closest(".view").querySelector(".bar button"))?.focus({ preventScroll: true });
}

function focusInList(had) {
  if (!had) return;
  const n = [...$("list").querySelectorAll(`[data-${had.attr}]`)].find((x) => x.dataset[had.attr] === had.value);
  (n && had.attr === "why" ? n.querySelector("summary") : n)?.focus({ preventScroll: true });
}

// How many columns fit, never more than there are cards.
function columnsFor(n) {
  return Math.min(n, 1 + [wide, ...wider].filter((m) => m.matches).length);
}

function connNote() {
  const causes = state.pcs.filter((p) => (live.get(p.key) || {}).error === "offline").map((p) => reachWhy.get(p.key) || "");
  const text = setup.connText({ online: navigator.onLine !== false, causes, total: state.pcs.length, here: hereWords() });
  setText($("conn-note"), text);
  $("conn-note").hidden = !text;
  return text ? ["network", "none"] : [];
}

// The PCs that don't have this device's new alert address yet: one line for all of them, the reason behind "Why?". Not
// while nothing answers here, and a PC that no longer knows this device has its own words on its card.
function drawOwed(quiet) {
  const pcs = alertsNow === "on" && !quiet ? oldAddressPcs().filter((p) => untold.get(p.key)?.sure && live.get(p.key)?.error !== "token") : [];
  const { text, why } = setup.owedNote(pcs.map((p) => ({ name: pcName(p), app: p.app, kind: untold.get(p.key).kind })));
  setText($("owed-text"), text);
  setText($("owed-why"), why);
  $("owed").hidden = !text;
}

function renderList() {
  // A list out of sight has no heights to pack the columns by, and nobody to draw it for.
  listDue = $("home").hidden;
  if (listDue) return;
  const list = $("list");
  const now = Date.now();
  saidOnce = new Set(connNote()); // said at the top: not again on the first card
  const quiet = saidOnce.size > 0;
  drawOwed(quiet);
  pruneCleared();
  if (!state.pcs.length) {
    rowsById = new Map();
    if (listOrder !== "empty") list.replaceChildren(emptyState());
    listOrder = "empty";
    cardNodes = new Map();
    $("home").classList.remove("solo");
    $("summary").hidden = true;
    $("drops").hidden = true;
    tick();
    return;
  }
  otherKeys = new Set(push.otherKeyPcs(state.pcs).map((p) => p.key));
  const groups = buildGroups(entries(), now, cleared);
  // More than one PC stopped answering mid-run: one Clear all above the cards.
  const warned = groups.filter((g) => g.drops.length).length;
  const wasRows = rowsById;
  rowsById = new Map();
  dropsOf = new Map();
  const cards = groups.map((g) => pcCard(g, now));
  const n = columnsFor(cards.length);
  const order = JSON.stringify([n, wide.matches, ...groups.map((g) => g.id)]);
  if (order !== listOrder && pressing) {
    rowsById = new Map([...wasRows, ...rowsById]);
    drawAfterPress = true;
    return;
  }
  $("drops").hidden = warned < 2;
  setText($("drops-text"), `${warned} PCs stopped answering`);
  const had = listFocus();
  if (order === listOrder) {
    groups.forEach((g, i) => {
      const old = cardNodes.get(g.id);
      for (const c of ["solo", "span-all", "flash"]) if (old.classList.contains(c)) cards[i].classList.add(c);
      patchInto(old, cards[i]);
    });
  } else {
    placeCards(list, cards, n);
    listOrder = order;
    cardNodes = new Map(groups.map((g, i) => [g.id, cards[i]]));
  }
  if (had && !sameControl(listFocus(), had)) focusInList(had); // (two tasks can have changed places)
  $("summary").hidden = false;
  $("home").classList.toggle("solo", wide.matches && cards.length === 1);
  tick();
}

// The cards on the page, in n columns. Each card goes in the shortest column so far: no hole beside a tall card, and
// the first cards (the most urgent) side by side at the top. Measured in the first column; all are as wide.
function placeCards(list, cards, n) {
  const add = cards.length < 2 ? [addButton("Add a PC", "btn ghost wide add-more")] : []; // (then the + at the top is enough)
  list.dataset.cols = n;
  if (n < 2) {
    if (wide.matches && cards.length === 1) cards[0].classList.add("solo");
    list.replaceChildren(...cards, ...add);
    return;
  }
  const cols = Array.from({ length: n }, () => el("div", "list-col"));
  // Two columns and an odd count: the last (least urgent) card goes under both, at the left, so no column ends half empty.
  const last = n === 2 && cards.length % 2 ? cards[cards.length - 1] : null;
  if (last) last.classList.add("span-all");
  const packed = last ? cards.slice(0, -1) : cards;
  list.replaceChildren(...cols, ...(last ? [last] : []));
  cols[0].append(...packed);
  const heights = packed.map((c) => c.offsetHeight);
  const tall = cols.map(() => 0);
  packed.forEach((c, i) => {
    const k = tall.indexOf(Math.min(...tall));
    cols[k].append(c);
    tall[k] += heights[i];
  });
}

// One set of listeners for the whole list (see rowButton).
function setupList() {
  const list = $("list");
  let pressedOn = null; // what the finger went down on: a refresh can put another task under it before it is lifted
  const open = (target) => {
    let n = target.closest("[data-row], [data-qf], [data-clear], [data-add]");
    if (!n || !list.contains(n)) return false;
    if (pressedOn && !sameControl(listControl(n), pressedOn)) {
      n = [...list.querySelectorAll(`[data-${pressedOn.attr}]`)].find((x) => x.dataset[pressedOn.attr] === pressedOn.value);
      if (!n) return false;
    }
    if ("clear" in n.dataset) clearDrops(dropsOf.get(n.dataset.clear) || []);
    else if ("add" in n.dataset) openAdd();
    else if ("qf" in n.dataset) openDetail(n.dataset.qf, "", "quefix");
    else if (rowsById.has(n.dataset.row)) openDetail(rowsById.get(n.dataset.row).pcKey, rowsById.get(n.dataset.row).task.id);
    return true;
  };
  list.addEventListener("click", (e) => {
    open(e.target);
    pressedOn = null;
  });
  list.addEventListener("keydown", (e) => {
    if ((e.key !== "Enter" && e.key !== " ") || e.target.getAttribute("role") !== "button") return;
    e.preventDefault();
    pressedOn = null;
    if (!e.repeat) open(e.target);
  });
  for (const box of [list, $("done-alerts")]) box.addEventListener("toggle", (e) => {
    const key = e.target.dataset.why;
    if (!key) return;
    if (e.target.open) whyOpen.add(key);
    else whyOpen.delete(key);
  }, true); // "toggle" doesn't bubble
  list.addEventListener("pointerdown", (e) => {
    pressing = true;
    pressedOn = listControl(e.target);
  });
  for (const type of ["pointerup", "pointercancel"]) {
    addEventListener(type, () => {
      if (!pressing) return;
      pressing = false;
      if (drawAfterPress) setTimeout(renderList, 0); // after the click that follows
      drawAfterPress = false;
    });
  }
}

function render() {
  renderList();
  if (detailOf) renderDetail();
  redrawAlert();
  badge();
  tryOpen();
}

// Every second: the countdowns and how old the answers are, without rebuilding the rows. The time is the newest answer's, so
// it never says "just now" for a round no PC answered.
function tick() {
  updater?.take(); // what held a new version back may have ended
  if (document.hidden) return; // drawn again as it is looked at (onOpen)
  const now = Date.now();
  const sum = $("summary");
  if (!sum.hidden) {
    const n = new Set(entries().map((e) => e.pcId || e.device)).size;
    const last = Math.max(0, ...state.pcs.map((p) => (live.get(p.key) || {}).okAt || 0));
    const words = [`${n} ${n === 1 ? "PC" : "PCs"} · `, asked && last ? "updated " : "", !asked ? "checking…" : last ? agoText(now - last) : "no answer yet"];
    words.forEach((w, i) => setText(sum.children[i], w)); // (the narrowest phones have no room for the middle one: app.css)
  }
  for (const node of document.querySelectorAll("#list [data-row]")) {
    const r = rowsById.get(node.dataset.row);
    if (r) fillTime(node, r, now);
  }
  let turned = false;
  for (const n of document.querySelectorAll("#list [data-scanned]")) {
    const q = live.get(n.dataset.scanned)?.status?.quefix, st = q && quefixNow(n.dataset.scanned, q, now);
    if (!st) continue;
    if (stands(st) !== n.dataset.stands) turned = true; // its colours change too
    setText(n, st.text.replace(/^Live · /, ""));
  }
  if (turned && !$("home").hidden) return renderList(); // (and tick runs again)
  redrawAlert();
  if (!detailOf) return;
  if (detailOf.view !== "quefix") renderDetail();
  else { // up to 100 rows, which change only with a new answer, or when this one is live no more
    quefixSub(now);
    if (!qfDrawn || quefixSig(now) !== qfDrawn.sig) renderQuefix();
  }
}

// ---------- Detail view: what the issue is and what to do ----------

let detailOf = null; // { key, taskId } of the open detail view

function factRow(label, value, cls = "") {
  const row = el("div", `fact ${cls}`.trim());
  row.append(el("span", "fact-label", label), el("span", "fact-value", value));
  return row;
}

function group(title) {
  return el("h3", "group", title);
}

// Why the figures on a page are old: the PC gave no answer, refused this device, or answered with an error.
function troubleText(l, device, now) {
  return l.error === "offline" ? reachText(device, l.okAt, now) : appNote({ state: l.error === "token" ? "token" : "error", okAt: l.okAt }, device, now);
}

let qfDrawn = null; // the QueFix reading on the page, and how it stood when it was drawn: { q, sig }
let qfWaits = 0; // a new one waits until the finger has left the list

// The line under the PC's name, always in sight: "Live · scanned 8 s ago", "Last reading 12 min ago". It speaks of the reading
// that is on the page.
function quefixSub(now) {
  const st = qfDrawn?.q ? quefixNow(detailOf.key, qfDrawn.q, now) : null;
  barSub(st ? st.text : "", !!st && st.live);
}

function quefixSig(now) {
  const pc = state.pcs.find((p) => p.key === detailOf.key), l = (pc && live.get(pc.key)) || {};
  const st = pc && l.status?.quefix ? quefixNow(pc.key, l.status.quefix, now) : null;
  return JSON.stringify([!!pc, st && st.live, st && st.old, pc && quefixWhy(pc, l, st)]);
}

// Why the reading on the page isn't live, as far as it is known: { text, warn }, or null.
function quefixWhy(pc, l, st) {
  const device = pcName(pc), task = l.status && l.status.tasks.find((t) => t.id === QUEFIX_TASK);
  if (l.error === "offline") {
    const cause = reachWhy.get(pc.key), hint = setup.reachHint(cause, { device, app: pc.app, here: hereWords() });
    return { text: cause && cause !== "pc" ? hint : `${device} doesn’t answer. ${hint}`, warn: true };
  }
  if (l.error) return { text: doubtText(l.error === "token" ? "token" : "error", pc)[0], warn: true };
  if (!isFresh(l)) return { text: `Checking with ${device}…` };
  if (task && task.needsYou) return { text: task.reason || "QueFix needs you on the PC.", warn: true };
  const text = st ? quefixWaits(l.status.quefix, st, device) : "";
  return text ? { text } : null;
}

function quefixName(r, name) {
  const who = el("div", "qf-who");
  who.append(el("span", "qf-name", profileWord(name)));
  if (r.desktop) who.append(el("span", "qf-desk", `Desktop ${r.desktop}`));
  return who;
}

// The place as TabGod shows it: an unsure one ends in "?", an unreadable one is just "?".
function quefixPlace(r) {
  const place = r.position && r.position !== "?" ? r.position : r.sure ? "–" : "";
  const p = el("span", "qf-pos", place);
  if (!r.sure) p.append(el("span", "qf-q", place ? " ?" : "?"));
  return p;
}

function quefixItem(r, cls, key, words = "", name = r.name) {
  const row = el("div", `${cls}${r.near ? " near" : ""}${r.sure ? "" : " unsure"}`);
  row.dataset.k = key;
  row.setAttribute("role", "listitem");
  row.append(quefixName(r, name), quefixPlace(r));
  const place = !r.position || r.position === "?" ? "place not read" : r.bar || /%$/.test(r.position) ? `progress ${r.position}` : `queue ${r.position}`;
  row.setAttribute("aria-label", `${profileWord(name)}, ${place}${r.sure || place === "place not read" ? "" : ", not sure"}${r.near ? ", near the front" : ""}${words}${r.desktop ? `, desktop ${r.desktop}` : ""}`);
  return row;
}

// With several links for each profile: a list for each link ("separate"), one of all ("all"), or one link's (its number).
const QF_LINKS_KEY = "lmk.quefixLinks";
let qfPick = "";
try {
  qfPick = localStorage.getItem(QF_LINKS_KEY) || "";
} catch {
  // blocked storage: as it is at first
}
const quefixPick = (q) => (qfPick === "all" || q.links.some((x) => String(x.link) === qfPick) ? qfPick : "separate");

function pickLinks(pick) {
  qfPick = pick;
  try {
    localStorage.setItem(QF_LINKS_KEY, pick);
  } catch {
    // only until the app is closed, then
  }
  renderQuefix(true);
}

function quefixSwitch(q, pick) {
  const box = el("div", "seg qf-switch");
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", "Which queues to show");
  const add = (value, name, small, said) => {
    const b = el("button");
    b.type = "button";
    b.dataset.k = b.dataset.qflinks = value;
    b.setAttribute("aria-pressed", String(value === pick));
    b.setAttribute("aria-label", `${name}, ${said}`);
    b.append(el("span", null, name), el("small", null, small));
    box.append(b);
  };
  const n = q.links.filter((x) => x.link).length;
  add("separate", "Separate", `${n} links`, `a list for each of ${n} links`);
  add("all", "All", String(q.windows), `${q.windows} windows in one list`);
  for (const x of q.links) add(String(x.link), x.link ? linkName(x) : "Other", String(x.windows), linkSum(x));
  return box;
}

// Nothing on the page moves while a finger is on it or the list still rolls.
const ROLL_MS = 300;
const HELD_MS = 10_000; // (a finger whose lifting was never told doesn't hold the page for ever)
let rolledAt = 0, fingerAt = 0;
function setupQuefix() {
  $("detail-body").addEventListener("click", (e) => {
    const pick = e.target.closest("[data-qflinks]");
    if (pick) return pickLinks(pick.dataset.qflinks);
    const b = e.target.closest("[data-jump]");
    if (!b) return;
    const find = () => [...$("detail-body").querySelectorAll("[data-k]")].find((n) => n.dataset.k === b.dataset.jump);
    if (!find() && qfDrawn?.q?.links) { // it is in another link's list than the one that is shown
      qfPick = "separate";
      renderQuefix(true);
    }
    const part = find();
    if (part) toTop(part);
  });
  addEventListener("scroll", () => (rolledAt = Date.now()), { passive: true });
  $("detail").addEventListener("pointerdown", () => (fingerAt = Date.now()));
  for (const type of ["pointerup", "pointercancel"]) addEventListener(type, () => (fingerAt = 0));
  // (a finger that scrolls cancels its pointer, and is still there)
  $("detail").addEventListener("touchstart", () => (fingerAt = Date.now()), { passive: true });
  for (const type of ["touchend", "touchcancel"]) addEventListener(type, (e) => (fingerAt = e.touches && e.touches.length ? Date.now() : 0), { passive: true });
}

// Draws what is new so that the rows in sight stay where they are: most of them keep their height on the screen, and the
// page is scrolled by what came or went above them. At the very top there is nothing above, and the news shows.
function keepPlace(body, draw) {
  if (!(scrollY > 0)) return draw();
  const top = (n) => n.getBoundingClientRect().top;
  const bar = $("detail").querySelector(".bar").getBoundingClientRect().bottom;
  const was = [...body.querySelectorAll(".qf-item")].map((n) => [n, top(n)]).filter(([, y]) => y >= bar && y < innerHeight);
  draw();
  const moved = was.filter(([n]) => n.isConnected).map(([n, y]) => top(n) - y).sort((a, b) => a - b);
  const by = moved.length ? moved[moved.length >> 1] : 0;
  if (Math.abs(by) >= 1) scrollTo(0, scrollY + by);
}

// QueFix: is it live, who is near the front, what is out of order and what to do, then every window.
const FRONT_MAX = 5;
function renderQuefix(picked = false) {
  const pc = state.pcs.find((p) => p.key === detailOf.key);
  const l = (pc && live.get(pc.key)) || {};
  const q = (l.status && l.status.quefix) || null;
  const now = Date.now();
  if (!picked && qfDrawn && qfDrawn.q && q && (since(fingerAt) < HELD_MS || since(rolledAt) < ROLL_MS)) {
    clearTimeout(qfWaits);
    qfWaits = setTimeout(() => detailOf && detailOf.view === "quefix" && renderQuefix(), ROLL_MS);
    quefixSub(now);
    return;
  }
  qfDrawn = { q, sig: quefixSig(now) };
  quefixSub(now);
  const st = pc && q ? quefixNow(pc.key, q, now) : null;
  const why = pc ? quefixWhy(pc, l, st) : null;
  // What it comes down to, and beside it (under it on a phone) every window.
  const side = el("div", "part"), main = el("div", "part");
  side.dataset.k = "side";
  main.dataset.k = "main";
  const add = (key, node, part = side) => {
    node.dataset.k = key;
    part.append(node);
    return node;
  };
  const note = () => why && add("why", el("p", `qf-note${why.warn ? " warn" : ""}`, why.text));
  if (!q) {
    note();
    const task = l.status && !l.error && isFresh(l) && l.status.tasks.find((t) => t.id === QUEFIX_TASK && (t.running || t.needsYou));
    if (!pc || (isFresh(l) && !l.error)) {
      const box = add("none", el("div", "card nothing"));
      if (task) box.append(el("b", null, "No reading yet"), el("span", null, `QueFix is live on ${pcName(pc)}. Its first scan hasn’t ended yet.`));
      else box.append(el("b", null, "QueFix isn’t on any more"), el("span", null, pc ? `TabGod on ${pcName(pc)} shows it while live mode is on, or for 10 minutes after a scan.` : "That PC was removed."));
    }
    patchKeyed($("detail-body"), [side]);
    return;
  }
  const old = st.old ? " old" : st.waiting ? " waits" : "";
  const top = add("top", el("div", "qf-top"));
  const tags = el("div", "detail-meta");
  tags.append(...quefixPills(q, st.old || st.waiting, true));
  top.append(el("h2", "detail-task", "QueFix"), tags, el("p", "muted", quefixSum(q)));
  note();

  if (!q.rows.length) {
    const n = q.windows, on = pcName(pc), box = add("none", el("div", "card nothing"));
    if (n) box.append(el("b", null, "No number to show yet"), el("span", null, `TabGod found ${n} ${n === 1 ? "window but could read no number in it" : "windows but could read no number in any of them"}. Check on ${on} that ${n === 1 ? "it shows" : "they show"} one.`));
    else box.append(el("b", null, "No queue window"), el("span", null, `Open one on ${on}: it shows here after TabGod's next scan.`));
  }

  // The names two rows share (one profile, two windows) are told apart by their turn.
  const keys = new Map(), turn = new Map();
  for (const r of q.rows) {
    const n = (turn.get(r.name) || 0) + 1;
    turn.set(r.name, n);
    keys.set(r, `${r.name}#${n}`);
  }
  const near = q.rows.filter((r) => r.near);
  if (near.length) {
    add("near-h", group("Near the front"));
    const box = add("near", el("div", `card qf-front${old}`));
    box.setAttribute("role", "list");
    for (const r of near.slice(0, FRONT_MAX)) box.append(quefixItem(r, "qf-lead", keys.get(r)));
    if (q.nearCount > FRONT_MAX || q.nearCount > near.length) {
      const more = el("p", "qf-more", `and ${q.nearCount - Math.min(near.length, FRONT_MAX)} more`);
      more.dataset.k = " more";
      box.append(more);
    }
  }
  if (q.order === "out") {
    add("out-h", group("Out of order"));
    const box = add("out", el("div", `card qf-pairs${old}`));
    for (const p of q.outOfOrder) box.append(el("p", "qf-pair", pairText(p)));
    const more = q.outOfOrderCount - q.outOfOrder.length;
    if (more > 0) box.append(el("p", "qf-more", q.outOfOrder.length ? `and ${more} more` : `${more} ${more === 1 ? "pair" : "pairs"} of windows`));
    box.append(el("p", "qf-do", sortText(q, pcName(pc))));
  }
  if (q.rows.length) {
    const pick = q.links ? quefixPick(q) : "all", bad = outOfOrderRows(q);
    const head = add("list-h", el("div", "group qf-head"), main);
    head.append(el("h3", null, pick === "all" ? "All windows" : "By link"), el("span", null, quefixSort(q)));
    if (q.links) add("switch", quefixSwitch(q, pick), main);
    // One list, of `rows`; inside a link's own its name doesn't say the link again.
    const fill = (rows, inLink) => {
      const list = el("div", `card qf-list${old}`);
      list.setAttribute("role", "list");
      for (const r of rows) {
        if (!r.sure && !list.querySelector(".qf-unsure")) { // (they are the last ones)
          const why = el("div", "qf-unsure");
          why.dataset.k = " unsure";
          why.setAttribute("role", "listitem");
          why.append(el("b", null, "Not sure"), el("span", null, "TabGod couldn’t read these for certain, so the order leaves them out."));
          list.append(why);
        }
        list.append(quefixItem(r, `qf-item${bad.has(r) ? " bad" : ""}`, keys.get(r), bad.has(r) ? ", out of order" : "", inLink ? nameInLink(r) : r.name));
      }
      return list;
    };
    if (pick === "all") add("list", fill(q.rows, false), main);
    else {
      const box = add("links", el("div", "qf-links"), main);
      for (const x of q.links.filter((l) => pick === "separate" || String(l.link) === pick)) {
        const sec = add(`link ${x.link}`, el("section", "qf-link"), box), rows = q.rows.filter((r) => r.link === x.link);
        const top = add("h", el("div", "qf-link-head"), sec);
        top.append(el("h4", null, linkName(x)), el("span", null, linkSum(x)));
        const list = add("list", rows.length ? fill(rows, true) : el("p", "card qf-none", `No queue number on ${x.link ? `link ${x.link}` : "the other windows"}.`), sec);
        if (rows.length) list.setAttribute("aria-label", linkName(x));
      }
    }
    if (q.cut) add("foot", el("p", "foot", `The first ${q.rows.length} of ${q.windows} windows.`), main); // (TabGod sends no more)
  }
  const draw = () => patchKeyed($("detail-body"), main.childNodes.length ? [side, main] : [side]);
  if (picked) draw(); // (other rows than before: there is no place to keep)
  else keepPlace($("detail-body"), draw);
}

// The small line under the PC's name in the detail view's top bar, which stays put while a long list scrolls.
function barSub(text, live = false) {
  const sub = $("detail-sub");
  setText(sub, text);
  sub.classList.toggle("live", live);
  sub.hidden = !text;
}

// A PC's question answered from here: the same as pressing the button on the PC (clicks: setupDetail). The same
// buttons in the same order on a task's page and on an alert's, then what came of it. kind: what the wait is (lib/answer.mjs questionKind).
function addAnswers(box, question, key, lead = "", kind = "") {
  const av = answerView(question, lastAnswer(key), kind);
  if (av.buttons.length) {
    if (asks.id !== question.id) asks = { id: question.id, at: Date.now() };
    if (lead) box.append(el("p", "answer-or", lead));
    const row = el("div", "answers");
    for (const b of av.buttons) {
      const btn = el("button", `btn ${b.answer === "skip" ? (kind === "email_check" ? "ghost" : "danger") : b.answer === "do_it" ? "" : "ghost"}`.trim(), b.label);
      btn.type = "button";
      btn.dataset.answer = b.answer;
      btn.dataset.q = question.id;
      row.append(btn);
    }
    box.append(row);
  }
  if (av.result) box.append(el("p", `answer-result ${av.result.state}`, av.result.text));
}

// "I'll do it" was sent from here, and the app still waits for that step at the PC. (Once it moves on, that is dealt with.)
// To "Is this the form's email?" it means yes: there is no step then, and the run goes on.
function stepIsYours(key, t) {
  const was = lastAnswer(key);
  return !!was && was.state === "ok" && was.answer === "do_it" && was.kind !== "email_check" && !was.over && (was.count == null || was.count === handled(t));
}

// What a PC says after that answer: Sign Me Up waits while the person does the step (a wait of its own, no longer the
// question that was answered), and the step is over once it waits no more.
function followStep(key, t) {
  const was = sent.get(key);
  if (!was || was.state !== "ok" || was.answer !== "do_it") return;
  if (t.needsYou) was.waits ||= t.detail?.question?.id !== was.question;
  else if (was.waits) was.over = true;
}

// An answer can't be taken back, so a tap counts only when it was meant for the question it lands on: not the second
// tap of a double tap that opened the page, and not a finger that went down before the next question came.
const SETTLE_MS = 400;
// (a phone's clock can be put back: a moment that seems still to come has passed)
const settled = (from) => since(from) >= SETTLE_MS;
let asks = { id: "", at: 0 }; // the question under the buttons, and since when it is there
let fingerOn = ""; // the question whose button a finger went down on
let fingerTimer = 0;
function setupAnswers(body, send) {
  body.addEventListener("pointerdown", (e) => {
    clearTimeout(fingerTimer); // of the tap before this one
    fingerOn = e.target.closest("[data-answer]")?.dataset.q || "";
  });
  body.addEventListener("click", (e) => {
    const b = e.target.closest("[data-answer]");
    if (!b || (fingerOn && fingerOn !== b.dataset.q) || !settled(asks.at)) return;
    send(b.dataset.q, b.dataset.answer);
  });
}

// What came of the last answer sent for a task, for as long as it is news.
const RESULT_MS = 10 * 60_000;
function lastAnswer(key) {
  const r = sent.get(key);
  return r && (r.state === "sending" || since(r.at) < RESULT_MS) ? r : null;
}

function renderDetail() {
  holdFocus($("detail-body"), drawDetail);
}

function drawDetail() {
  if (detailOf.view === "quefix") return renderQuefix();
  barSub("");
  const body = $("detail-body");
  const pc = state.pcs.find((p) => p.key === detailOf.key);
  const l = (pc && live.get(pc.key)) || {};
  const t = l.status && l.status.tasks.find((x) => x.id === detailOf.taskId);
  const now = Date.now();
  const nodes = [];
  if (!pc || !t) {
    const box = el("div", "card nothing");
    box.append(el("b", null, "This task isn't on the list any more"),
      el("span", null, pc ? `${pcName(pc)} no longer shows it. It may have finished or been removed.` : "That PC was removed."));
    patchChildren(body, [box]);
    return;
  }
  const device = pcName(pc);

  // The PC's name is in the top bar (openDetail); here only the app's badge.
  const top = el("div", "card detail-top");
  const line = el("div", "detail-line");
  line.append(appBadge(pc.app));
  // How its app is, as the card on the list says it: what a PC that doesn't answer said last is not what it does now.
  const how = buildGroups(entries().filter((e) => e.key === pc.key), now, cleared)[0].apps[0].state;
  const silent = how === "dropped" || how === "offline";
  const doubt = silent || how === "token" || (how !== "ok" && !t.needsYou);
  const shown = silent && awayHere(pc) ? "offline" : how; // (this device's own connection: not a word about the PC)
  const pill = doubt ? el("span", `pill ${CHIP[shown]}`.trim(), silent && reachWhy.get(pc.key) === "slow" ? "No status" : GROUP_LABELS[shown])
    : !t.needsYou && stepIsYours(`${pc.key}/${t.id}`, t) ? el("span", "pill warn", "Your turn")
      : el("span", t.needsYou ? "pill red" : t.running ? "pill on" : "pill", taskState(t));
  const name = el("h2", "detail-task", t.name);
  const upd = el("span", l.error ? "updated warn" : "updated", silent && l.okAt ? `Last seen ${agoText(now - l.okAt)}` : l.error ? troubleText(l, device, now)
    : l.okAt ? `${isFresh(l) ? "Updated" : "Last known"} ${agoText(now - l.okAt)}` : "");
  top.append(line, name);
  const meta = el("div", "detail-meta");
  meta.append(pill, upd);
  top.append(meta);
  nodes.push(top);
  if (how !== "ok" && (doubt || l.error)) {
    const c = el("div", how === "connecting" ? "card todo calm" : "card todo");
    for (const s of doubtText(how, pc, t)) c.append(el("p", null, s));
    nodes.push(c);
  }

  const wrong = whatsWrong(pc.app, t, now);
  if (wrong) {
    nodes.push(group("What's wrong"));
    const box = el("div", "card wrong");
    box.append(el("p", "wrong-title", whole(wrong.title)));
    if (wrong.kind && wrong.kind.toLowerCase() !== wrong.title.toLowerCase()) box.append(el("p", "wrong-kind", wrong.kind));
    for (const [k, v] of wrong.facts) box.append(factRow(k, v));
    nodes.push(box);
    nodes.push(group("What to do"));
    const todo = el("div", "card todo");
    todo.append(el("p", null, whole(whatToDo(pc.app, t, device))));
    addAnswers(todo, t.detail && t.detail.question, `${pc.key}/${t.id}`, "Or answer from here:", questionKind(pc.app, t, t.detail?.question?.id));
    nodes.push(todo);
  } else if (!doubt) {
    const was = lastAnswer(`${pc.key}/${t.id}`);
    const unsure = !!was && was.state === "error" && was.why === "lost";
    const yours = !!was && was.state === "ok" && was.answer === "do_it" && was.kind !== "email_check"; // the app waits for that step
    const over = yours && !stepIsYours(`${pc.key}/${t.id}`, t);
    const ok = el("div", yours && !over ? "card todo" : "card todo calm");
    ok.append(el("p", null, yours && !over ? `Do the step on ${device}.` : unsure ? `Nothing needed from you right now, though ${device} never confirmed your answer.`
      : t.running ? "Nothing needed from you right now. It carries on by itself." : "Nothing needed from you right now."));
    if (!over && !(was && was.why)) addAnswers(ok, null, `${pc.key}/${t.id}`); // what came of an answer sent from here
    nodes.push(ok);
  }

  const first = nodes.splice(0); // what it is and what to do; beside it on a wide screen: how far it is, and what went wrong
  nodes.push(group("Progress"));
  const prog = el("div", "card progress");
  const tiles = el("div", "tiles");
  for (const [label, v, bad] of [["Done", t.done], ["Failed", t.failed, true], ["Left", t.left]]) {
    const tile = el("div", bad && v ? "tile bad" : "tile");
    tile.append(el("b", null, v == null ? "–" : String(v)), el("span", null, label));
    tiles.append(tile);
  }
  prog.append(tiles, progressBar(t));
  const rt = rowTime(t, now, l.fetchedAt);
  prog.append(factRow("Time left", rt.left ? (rt.left === "learning the form" || /^under /.test(rt.left) ? rt.left : `about ${rt.left}`) : t.left === 0 ? (t.failed ? "none" : pc.app === "anyphone" ? "none: all done" : "none: everyone is done") : "not known yet"));
  if (rt.by) prog.append(factRow("Finish", rt.by.replace(/^by /, "about ")));
  // AnyPhone counts SIMs and texts, not people.
  prog.append(factRow(pc.app === "anyphone" ? "Per item" : "Per person", t.perPersonSeconds != null ? `about ${perPersonText(t.perPersonSeconds)}` : "not known yet"));
  nodes.push(prog);

  const second = nodes.splice(0);
  const rec = el("div", "card recent");
  const recent = (t.detail && t.detail.recent) || [];
  if (t.detail) nodes.push(group("Recent problems"), rec); // (an app that sends none has nothing to say here)
  if (!recent.length) rec.append(el("p", "muted pad", "None reported."));
  for (const p of recent) {
    const row = el("div", "problem");
    const head = el("div", "problem-head");
    head.append(el("span", p.result === "skipped" ? "pill" : "pill bad", p.result === "skipped" ? "Skipped" : "Failed"),
      el("span", "problem-at", p.at != null ? whenText(p.at, now) : ""));
    row.append(head, el("p", null, p.reason || "No reason given."));
    rec.append(row);
  }
  // Rebuilt every second for the countdowns, but only changed text reaches the page (lib/patch.mjs).
  patchChildren(body, inParts(first, second, ...(nodes.length ? [nodes] : [])));
}

const toTop = (n) => n.scrollIntoView({ block: "start", behavior: calm.matches ? "auto" : "smooth" });

// Side by side on a wide screen, one under the other on a phone.
function inParts(...parts) {
  return parts.map((nodes) => {
    const box = el("div", "part");
    box.append(...nodes);
    return box;
  });
}

// Whether a PC gives no answer because this device is offline: nothing is known of the PC then.
const awayHere = (pc) => navigator.onLine === false || reachWhy.get(pc.key) === "network";

// What a run's page says while its PC gives no fresh answer (state: buildGroups), and what to do about it.
function doubtText(how, pc, t) {
  const device = pcName(pc), app = APP_NAMES[pc.app] || "the app";
  if (how === "token") return [`${device} answers, but no longer knows this device. ${setup.pairWhere(device, pc.app)} After that, tap Pair again on the list here.`];
  if (how === "error") return [`${app} on ${device} answered with an error. If this stays, restart it there.`];
  if (how === "connecting") return [`Checking with ${device}…`];
  const why = reachWhy.get(pc.key);
  const mid = how === "dropped" && (t.running || t.needsYou) && !awayHere(pc);
  const who = why === "app" ? `${APP_NAMES[pc.app] || "The app"} on ${device}` : device; // (the PC itself answers)
  return [why === "slow" ? `No fresh status from ${app} on ${device}. This is what it said last.`
    : mid ? `${who} stopped answering in the middle of this run. This is what it said last.`
    : `No answer from ${who}. This is what it said last.`, setup.reachHint(why, { device, app: pc.app, here: hereWords() })];
}

function openDetail(key, taskId, view = "task", push = true, back = false) {
  const pc = state.pcs.find((p) => p.key === key);
  // Live mode's own task, as alerts and older entries name it, is the QueFix list.
  if (taskId === QUEFIX_TASK && pc && pc.app === "tabgod") [taskId, view] = ["", "quefix"];
  detailOf = { key, taskId, view };
  $("detail").classList.toggle("qf-page", view === "quefix");
  qfDrawn = null;
  asks = { id: "", at: 0 };
  $("detail-title").textContent = pc ? pcName(pc) : view === "quefix" ? "QueFix" : "Details"; // which PC, always
  renderDetail();
  show("detail", back);
  if (push) remember("detail", { key, taskId, view });
  $("detail-back").focus({ preventScroll: true });
}

function closeDetail() {
  if (!detailOf) return;
  const id = `${detailOf.key}/${detailOf.taskId}`;
  const qf = detailOf.view === "quefix" ? detailOf.key : "";
  detailOf = null;
  show("home", true);
  const row = [...document.querySelectorAll("#list [data-row], #list [data-qf]")]
    .find((n) => (qf ? n.dataset.qf === qf : n.dataset.row === id));
  if (row) row.focus({ preventScroll: true });
}

// Every screen but home is a history entry, so the phone's back gesture or button goes back a screen instead of
// leaving the app, and each Back/Cancel/Done goes back through history too.
function remember(id, args) {
  const entry = nav.entryFor(id, args);
  try {
    if (nav.sameEntry(history.state, entry)) history.replaceState(entry, "");
    else history.pushState(entry, "");
  } catch {
    // no history here: the on-screen buttons still work
  }
}

let wentBack = 0; // history.back() was asked for and hasn't happened yet: a second tap would leave the app
let cameBack = 0; // when it did: the second tap of a double tap would go back from the next screen too
function goBack() {
  if (since(wentBack) < 1000 || since(cameBack) < SETTLE_MS) return;
  if (history.state && history.state.lmk) {
    wentBack = Date.now();
    history.back(); // the screen closes through popstate
  } else toHome();
}

// The list in place of the screen that is open, without a tap on Back: this history entry is the list's from now on.
function listInstead() {
  show("home", true);
  try {
    history.replaceState(null, "");
  } catch {
    // no history here
  }
}

function toHome() {
  if (detailOf) closeDetail();
  else if ($("home").hidden) closeSheet();
}

// ---------- An alert's own page, and the recent alerts ----------

// The alert page open: its id, "" for the list of recent alerts, null for neither.
let alertOf = null;
let alertRec = null; // the alert drawn on that page

// A paired app by its PC's id: the app asked for, else another one on that PC (sameApp tells which it was: a task or a
// question belongs to its own app only).
// (`name`: the PC's, for two PCs with one id, see machineOf.)
function pcWith(id, app, name = "") {
  if (!id) return null;
  const all = state.pcs.filter((p) => p.pc === id && p.app === app);
  return all.find((p) => name && pcName(p) === name) || all[0] || state.pcs.find((p) => p.pc === id) || null;
}
const sameApp = (pc, app) => !!pc && (!app || pc.app === app);

// The paired PC an alert came from, if this device still has it.
const pcOfAlert = (rec) => (rec ? pcWith(rec.pc, rec.app, rec.pcName) : null);

// What the PC has said about the alert's task since the alert came: { task: null when it lists it no more }, null while it
// hasn't answered since.
function saidSince(pc, rec) {
  const l = live.get(pc.key);
  if (!isFresh(l) || l.error || l.askedAt <= rec.got) return null;
  return { task: l.status.tasks.find((x) => x.id === rec.task) || null };
}

// Whether it no longer asks the alert's question (answered there, or moved on).
function questionOver(pc, rec) {
  const now = saidSince(pc, rec);
  return !!now && now.task?.detail?.question?.id !== rec.question;
}

// What to do about an alert without a question once its PC has said more: { text, calm }, null when the alert's own words
// still hold.
function overtaken(pc, rec) {
  const now = ["needs_you", "failed", "stopped"].includes(rec.kind) && !alerts.isQuefix(rec) && rec.task ? saidSince(pc, rec) : null;
  if (!now) return null;
  const t = now.task, name = pcName(pc), quiet = rec.kind === "stopped" && rec.reason === "quiet";
  if (t?.running && !t.needsYou) return { text: `Nothing to do now: it is running${rec.kind === "needs_you" ? "" : " again"} on ${name}.`, calm: true };
  if (rec.kind === "needs_you") return t && !t.needsYou ? { text: `Nothing to do now: it doesn't need you on ${name} any more.`, calm: true } : null;
  if (t?.needsYou) return { text: `It ${quiet ? "goes on" : "was started again"}, and ${name} needs you. Open the task to see why.`, calm: false };
  return quiet ? { text: `${name} answers again, but this run isn't going any more. Look at ${APP_NAMES[pc.app] || "the app"} there.`, calm: false } : null;
}

// Whether a scan that ended after that QueFix alert was sent found the windows in order. Both times are the PC's clock.
function backInOrder(pc, rec) {
  const l = live.get(pc.key);
  const q = isFresh(l) && !l.error && l.status.quefix;
  return !!q && q.order === "in" && !!rec.at && q.scannedAt > rec.at && !l.status.tasks.some((t) => t.id === QUEFIX_TASK && t.needsYou);
}

function alertTime(rec) {
  const t = rec.at || rec.got;
  return `${whenText(t, Date.now())} · ${agoText(Date.now() - t)}`;
}

// The screen opens at once (so a tap always lands on it), and fills in when the device's store has answered. `from`: what
// the tap itself said (wantOpen): an alert that couldn't be kept here still leads to its task.
async function openAlert(id, push = true, back = false, from = null) {
  alertOf = id;
  detailOf = null;
  asks = { id: "", at: 0 };
  if (!alertRec || alertRec.id !== id) {
    alertRec = null;
    $("alert-title").textContent = "Alert";
    $("alert-sub").hidden = true;
    const c = el("div", "card todo calm");
    c.append(el("p", null, "Loading…"));
    $("alert-body").replaceChildren(c);
  }
  show("alert", back);
  if (push) remember("alert", { id });
  const rec = await alerts.getAlert(id);
  if (alertOf !== id) return; // another screen was opened meanwhile
  if (!rec && from && pcWith(from.pc, from.app)) {
    pendingOpen = wantOpen({ ...from, alert: "", reply: null });
    listInstead();
    tryOpen();
    refresh(true);
    return;
  }
  renderAlert(rec);
  if (rec && !rec.read) alerts.markRead(id).then(unreadDot);
}

// The open alert again: how long ago it was, and whether its PC still asks.
function redrawAlert() {
  if (alertOf && alertRec && !$("alert").hidden) renderAlert(alertRec);
}

function renderAlert(rec) {
  holdFocus($("alert-body"), () => drawAlert(rec));
}

function drawAlert(rec) {
  alertRec = rec;
  const body = [];
  if (!rec) {
    $("alert-title").textContent = "Alert";
    $("alert-sub").hidden = true;
    const c = el("div", "card todo calm");
    c.append(el("p", null, "This alert isn't on this device any more. It may have been cleared, or it came before this version of Let Me Know."));
    $("alert-body").replaceChildren(c, allAlertsButton());
    return;
  }
  setText($("alert-title"), alerts.kindLabel(rec));
  setText($("alert-sub"), alerts.sourceText(rec));
  $("alert-sub").hidden = false;

  const head = el("div", "card an-head");
  const pc = pcOfAlert(rec);
  const mine = sameApp(pc, rec.app);
  const there = mine && !!rec.task && !!live.get(pc.key)?.status?.tasks.some((x) => x.id === rec.task); // the PC still lists it: it can be opened
  const question = mine && rec.kind === "needs_you" && rec.task && rec.question && rec.answers.length > 0;
  const over = question && questionOver(pc, rec);
  const was = question ? lastAnswer(`${pc.key}/${rec.task}`) : null;
  const task = over && live.get(pc.key).status.tasks.find((x) => x.id === rec.task);
  const yours = !!task && !!was && was.question === rec.question && stepIsYours(`${pc.key}/${rec.task}`, task);
  head.append(el("h3", "an-title", rec.title), el("p", "an-text", rec.body));
  const top = [head];
  body.push(group("What to do"));
  const sorted = mine && alerts.isQuefix(rec) && rec.kind === "needs_you" && backInOrder(pc, rec);
  const other = !!task && task.needsYou && !yours; // the question is over, and the task waits for something else
  const later = mine && !question ? overtaken(pc, rec) : null;
  const todo = el("div", `card todo${yours || other || (later ? !later.calm : !over && !sorted && (["needs_you", "failed"].includes(rec.kind) || rec.reason === "quiet")) ? "" : " calm"}`);
  const asksThis = { id: rec.question, answers: rec.answers };
  const asked = question && !over ? live.get(pc.key)?.status?.tasks.find((x) => x.id === rec.task) : null;
  const kind = questionKind(rec.app, asked, rec.question) ?? kindInAlert(rec.app, rec.body); // (until its PC has said: by the alert's own words)
  const mute = !!was && was.question === rec.question && !!was.why; // it failed, in this device's own words: over is all there is to say
  const buttons = !!question && answerView(asksThis, lastAnswer(`${pc.key}/${rec.task}`)).buttons.length > 0;
  todo.append(el("p", null, yours ? `Do the step on ${pcName(pc)}.` : later ? later.text : other ? `${pcName(pc)} isn't asking this any more, but it needs you for something else. Open the task to see what.` : over ? `Nothing to do now: ${pcName(pc)} isn't asking this any more${mute && was.why === "lost" ? ", though it never confirmed your answer" : ""}.` : sorted ? `Nothing to do now: the last scan on ${pcName(pc)} found the windows in order.` : alerts.todoText(rec, buttons, rec.kind === "queue" ? !!pc : alerts.isQuefix(rec) ? !!(mine && rec.task) : there)));
  if (question) {
    if (!over) addAnswers(todo, asksThis, `${pc.key}/${rec.task}`, kind === "email_check" ? asked?.reason || "" : "", kind); // (the alert may have been about something before it)
    else if (was && was.question === rec.question && !mute && (yours || was.state !== "ok" || was.answer !== "do_it" || was.kind === "email_check")) addAnswers(todo, null, `${pc.key}/${rec.task}`); // what came of it
  }
  body.push(todo);

  // Ways into what sent it: the task or PC here, and the sender's own link.
  const go = el("div", "an-go");
  if (pc) {
    const label = alerts.isQuefix(rec) && pc.app === "tabgod" ? "Open QueFix" : there ? "Open this task" : `Open ${pcName(pc)}`;
    const b = el("button", question && !over ? "btn ghost wide" : "btn wide", label); // one main button on the page
    b.type = "button";
    b.dataset.go = "task"; // clicks: setupAlerts
    go.append(b);
  }
  if (rec.url) {
    const a = el("a", "btn ghost wide", `Open ${alerts.appName(rec.app)}`);
    a.href = rec.url;
    a.target = "_blank";
    a.rel = "noopener";
    go.append(a);
  }
  if (go.childNodes.length) body.push(go);

  const first = body.splice(0);
  body.push(group("Details"));
  const facts = el("div", "card an-facts");
  if (!rec.pcName && pc) facts.append(factRow("PC", pcName(pc))); // (the bar has the app, and the PC the alert names)
  if (rec.taskName) facts.append(factRow(rec.app === "anyphone" ? "Job" : "Task", rec.taskName));
  facts.append(factRow("When", alertTime(rec)));
  if (rec.at && Math.abs(rec.got - rec.at) > 120_000) facts.append(factRow("Arrived", whenText(rec.got, Date.now())));
  body.push(facts);
  if (rec.pc && !pc) body.push(el("p", "foot", "That PC isn't paired with this device now, so its live view can't open from here."));
  body.push(allAlertsButton());
  patchChildren($("alert-body"), inParts(top, first, body));
}

// The task's live page when the PC still shows it; else the list, at that PC's card (tryOpen), as a new history
// entry so Back comes back to the alert.
function openFromAlert(pc, rec) {
  if (alerts.isQuefix(rec) && pc.app === "tabgod") {
    openDetail(pc.key, "", "quefix"); // it says itself when QueFix isn't on any more
    refresh(true);
    return;
  }
  const task = sameApp(pc, rec.app) ? rec.task : "";
  const l = live.get(pc.key);
  const t = task && l && l.status && l.status.tasks.find((x) => x.id === task);
  if (t) return openDetail(pc.key, t.id);
  pendingOpen = wantOpen({ pc: rec.pc, app: pc.app, task, name: pcName(pc) });
  show("home");
  try {
    history.pushState(null, "");
  } catch {
    // no history here
  }
  tryOpen();
  refresh(true);
}

function allAlertsButton() {
  const b = el("button", "btn ghost wide an-all", "All recent alerts");
  b.type = "button";
  b.dataset.go = "all"; // clicks: setupAlerts
  return b;
}

async function openAlertList(push = true, back = false) {
  alertOf = "";
  show("alerts", back);
  if (push) remember("alerts");
  await fillAlertList();
}

// The list as the device's store has it now, if it is the screen that is open.
async function fillAlertList() {
  const list = await alerts.listAlerts();
  if (alertOf !== "" || $("alerts").hidden) return;
  renderAlertList(list);
  if (list.length) store.saveAlertsSeen(Math.max(...list.map(alerts.orderOf)));
  showUnread(list);
}

function renderAlertList(list) {
  const body = $("alerts-body");
  $("alerts-clear").hidden = !list.length;
  if (!list.length) {
    const c = el("div", "card todo calm");
    c.append(el("p", null, "No alerts yet. Alerts that arrive on this device show here, newest first."));
    body.replaceChildren(c);
    return;
  }
  const card = el("div", "card an-list");
  const now = Date.now();
  for (const rec of list) {
    const b = el("button", `an-row${rec.read ? "" : " unread"}`);
    b.type = "button";
    b.dataset.alert = rec.id; // clicks: setupAlerts
    const top = el("span", "an-row-top");
    top.append(el("span", `pill ${alerts.kindTone(rec)}`.trim(), alerts.kindLabel(rec)),
      el("span", "an-row-at", whenText(rec.at || rec.got, now)));
    b.append(top, el("span", "an-row-title", rec.title), el("span", "an-row-body", rec.body),
      el("span", "an-row-src", alerts.sourceText(rec)));
    card.append(b);
  }
  // Changed in place, so the keyboard's place stays; read further down, a new alert on top moves nothing in sight.
  const read = !$("alerts").hidden && scrollY > 0 ? document.documentElement.scrollHeight - scrollY : 0;
  holdFocus(body, () => patchChildren(body, [card, el("p", "foot", "Kept on this device only. The newest 200 are kept.")]));
  if (read) scrollTo(0, document.documentElement.scrollHeight - read);
}

let alertsKept = []; // the alerts on this device, as they were last read
async function unreadDot() {
  showUnread(await alerts.listAlerts());
}

// What came since: the list, if it is open, and the bell's dot.
const readAlerts = () => (alertOf === "" ? fillAlertList() : unreadDot());

// The bell's dot: alerts that came since the list was last looked at and haven't been opened.
function showUnread(list) {
  const isNew = list.length !== alertsKept.length || list[0]?.id !== alertsKept[0]?.id;
  alertsKept = list;
  if (isNew) renderList(); // (an alert can say that a run is over: pruneCleared)
  const seen = store.loadAlertsSeen();
  const n = list.filter((r) => !r.read && alerts.orderOf(r) > seen).length;
  $("alerts-unread").hidden = !n;
  $("open-alerts").setAttribute("aria-label", n ? `Recent alerts, ${n} new` : "Recent alerts");
}

function setupAlerts() {
  $("alerts-body").addEventListener("click", (e) => {
    const row = e.target.closest("[data-alert]");
    if (row) openAlert(row.dataset.alert);
  });
  $("alert-body").addEventListener("click", (e) => {
    const to = e.target.closest("[data-go]")?.dataset.go;
    const pc = pcOfAlert(alertRec);
    if (to === "all") openAlertList();
    else if (to && pc) openFromAlert(pc, alertRec);
  });
  setupAnswers($("alert-body"), (question, answer) => {
    const pc = pcOfAlert(alertRec);
    if (sameApp(pc, alertRec?.app)) sendAnswer(pc, alertRec.task, question, answer);
  });
  $("alerts-clear").addEventListener("click", async () => {
    if (!(await ask({ title: "Clear all alerts?", text: "Every alert kept on this device goes. The PCs aren't told.", yes: "Clear", danger: true }))) return;
    await alerts.clearAlerts();
    store.saveAlertsSeen(0); // the worker numbers from the start again
    renderAlertList([]);
    unreadDot();
  });
  unreadDot();
}

// ---------- Answering the PC's question from the phone ----------

// Sends one answer (a tap here, or an alert's button) and shows what came of it on that task's detail view. The PC
// takes a question's first answer only; a second tap while one is on its way does nothing.
const handled = (t) => (t.done || 0) + (t.failed || 0);
async function sendAnswer(pc, taskId, question, answer) {
  const key = `${pc.key}/${taskId}`;
  const task = () => live.get(pc.key)?.status?.tasks.find((x) => x.id === taskId);
  const was = lastAnswer(key);
  if (was && was.question === question && (was.state === "sending" || was.state === "ok")) return;
  const draw = () => {
    if (detailOf) renderDetail();
    redrawAlert();
  };
  const t = task(), count = t ? handled(t) : null; // once it moves on, the answer is dealt with
  sent.set(key, { question, answer, state: "sending", text: "Sending…", at: Date.now(), count });
  draw();
  // What the answer means goes by the question. From an alert's button, before the PC was asked, the alert says which it is.
  const asked = questionKind(pc.app, t, question);
  const kind = Promise.resolve(asked ?? alerts.listAlerts().then((all) => kindInAlert(pc.app, all.find((a) => a.question === question)?.body) ?? ""));
  // (a PC with words of its own on the button knows what it says after it)
  const ours = async () => (await kind) === "email_check" && !t?.detail?.question?.labels?.[answer];
  let res, why = ""; // why: it failed and the PC said nothing about it: "lost" (no reply came) or "failed"
  try {
    const at = Date.now(), send = () => pcApi.answer(pc, question, answer);
    // A phone that wakes up loses its first call: once more then. The PC takes a question's first answer only.
    const data = await send().catch((e) => {
      if (e.kind !== "offline" || navigator.onLine === false || Date.now() - at >= QUICK_MS) throw e;
      return sleep(AGAIN_MS).then(send);
    });
    res = resultOf(answer, { data }, pcName(pc), "", await ours());
  } catch (e) {
    res = resultOf(answer, { error: e }, pcName(pc), navigator.onLine === false ? hereWords() : "", await ours());
    if (!e.data?.message) why = e.kind === "offline" ? "lost" : "failed";
  }
  sent.set(key, { question, answer, state: res.ok ? "ok" : "error", text: res.text, why, at: Date.now(), count, kind: await kind });
  $("announce").textContent = res.text;
  render();
  refresh(true);
}

function answerTask(question, answer) {
  const pc = detailOf && state.pcs.find((p) => p.key === detailOf.key);
  if (pc) sendAnswer(pc, detailOf.taskId, question, answer);
}

function setupDetail() {
  $("detail-back").addEventListener("click", goBack);
  // One listener for the answer buttons: the view is patched in place every second, so its nodes carry none.
  setupAnswers($("detail-body"), answerTask);
  // (a touch's click comes a moment after its pointerup)
  for (const type of ["pointerup", "pointercancel"]) {
    addEventListener(type, () => {
      clearTimeout(fingerTimer);
      fingerTimer = setTimeout(() => (fingerOn = ""), 500);
    });
  }
  // Back (or forward) lands on an entry: show the screen it names, as it was.
  addEventListener("popstate", (e) => {
    if (wentBack) cameBack = Date.now();
    wentBack = 0;
    endAsk(false); // the question was about the screen being left
    if ($("whatsnew").open && newsModal) closeDialog($("whatsnew"));
    const to = nav.screenFor(e.state, state.pcs.map((p) => p.key));
    if (to.screen === "alert" || to.screen === "alerts") {
      detailOf = null;
      if (to.screen === "alert") openAlert(to.id, false, true);
      else openAlertList(false, true);
    } else if (to.screen === "detail") {
      openDetail(to.key, to.taskId, to.view, false, true);
    } else if (to.screen === "settings") {
      detailOf = null;
      alertOf = null;
      stopScan();
      if ($("settings").hidden) openSettings(false, true);
    } else if (to.screen === "add") {
      detailOf = null;
      // Back to Add a PC as it was left: the typed form, the found PC or the paired step stay; the camera restarts.
      if ($("add").hidden) {
        if (!$("scan-step").hidden) openAdd(false, true);
        else show("add", true);
      }
    } else if (to.screen === "report") {
      openReport("", false);
    } else toHome();
  });
  addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || $("ask").open || $("updating").open) return; // their own Esc: the "cancel" event
    if ($("whatsnew").open) closeDialog($("whatsnew"));
    else if ($("home").hidden) goBack();
  });
}

// ---------- Opening a PC or task from an alert ----------

// An alert's tap opens ./?pc=<pc id>&app=<app>&task=<task id> (or tells the open app the same by message).
let pendingOpen = readOpenParams();

// What a tap asks to see. `at`: only an answer the PC gave to a call made after it can say that a task isn't there.
// `name`: the PC's, when another PC has the same id (machineOf).
function wantOpen({ pc = "", app = "", task = "", reply = null, alert = "", name = "" }) {
  return { pc, app, task, reply, alert, name, at: Date.now(), until: Date.now() + 30_000, shown: false };
}

function readOpenParams() {
  const q = new URLSearchParams(location.search);
  if (!q.get("pc") && !q.get("alert")) return null;
  try {
    history.replaceState(null, "", location.pathname);
  } catch {
    // the address keeps its query: harmless
  }
  // An alert's answer button (Skip this person, I'll do it, Retry) adds &q=<question>&answer=<answer>: sent once.
  return wantOpen({ pc: q.get("pc") || "", app: q.get("app") || "", task: q.get("task") || "", reply: answerFromParams(q),
    alert: q.get("alert") || "" });
}

function tryOpen() {
  const o = pendingOpen;
  if (!o) return;
  const pc = pcWith(o.pc, o.app, o.name);
  if (pc && o.alert && !o.name && !o.lookedUp && machineOf(pc) !== pc.pc) {
    o.lookedUp = "asked"; // two PCs with that id: the alert says which one by its name
    alerts.getAlert(o.alert).then((rec) => {
      Object.assign(o, { name: rec?.pcName || "", lookedUp: "done" });
      tryOpen();
    });
  }
  if (o.lookedUp === "asked") return;
  const mine = sameApp(pc, o.app);
  // A plain tap opens that alert's own page, which works whatever the PC says now. An answer button goes on to the
  // task below, unless the app it is for isn't paired here any more: then the alert's page says so.
  if (o.alert && (!o.reply && !o.replied || !mine)) {
    pendingOpen = null;
    openAlert(o.alert, true, false, o);
    return;
  }
  if (!pc) {
    pendingOpen = null;
    return;
  }
  if (o.reply && o.task && mine) {
    const { question, answer } = o.reply;
    o.reply = null;
    o.replied = true;
    sendAnswer(pc, o.task, question, answer); // the PC says whether the question is still open
  }
  const l = live.get(pc.key);
  // A QueFix alert (task "quefix") opens QueFix, whatever it shows by now.
  if (o.task === QUEFIX_TASK && pc.app === "tabgod") {
    pendingOpen = null;
    if (!detailOf || detailOf.key !== pc.key || detailOf.view !== "quefix") openDetail(pc.key, "", "quefix");
    return;
  }
  const t = mine && o.task && l && l.status && l.status.tasks.find((x) => x.id === o.task);
  if (t) {
    pendingOpen = null;
    if (!detailOf || detailOf.key !== pc.key || detailOf.taskId !== t.id) openDetail(pc.key, t.id);
    return;
  }
  // No such task (or none named): show the PC's card, and stop looking once the PC has been asked since the tap.
  const known = isFresh(l) && !l.error;
  const done = (l && l.askedAt >= o.at) || (!o.task && known) || Date.now() > o.until;
  if (done) {
    pendingOpen = null;
    if (o.replied && o.alert) return void openAlert(o.alert); // its page says what came of the answer
    if ($("home").hidden) listInstead();
  }
  if (!o.shown && !$("home").hidden && (done || known)) {
    o.shown = true;
    const card = [...document.querySelectorAll("#list [data-group]")].find((n) => n.dataset.group === `id:${machineOf(pc)}`);
    if (card) {
      toTop(card);
      card.classList.add("flash");
      setTimeout(() => card.classList.remove("flash"), 1600);
    }
  }
}

let needsKept = ""; // what the worker was last told (store.saveNeeds)
function badge() {
  const seen = (p) => (live.get(p.key)?.error ? null : live.get(p.key)?.status) || null;
  const n = needsYouCount(state.pcs.map(seen));
  const tasks = {};
  for (const p of state.pcs) for (const t of seen(p)?.tasks || []) if (t.needsYou) tasks[`${p.app}|${p.pc}|${t.id}`] = true;
  if (asked && JSON.stringify(tasks) !== needsKept) {
    needsKept = JSON.stringify(tasks);
    store.saveNeeds({ at: Date.now(), tasks });
  }
  try {
    // (it can also be refused a moment later: no alerts allowed, no badge)
    if (n && navigator.setAppBadge) navigator.setAppBadge(n)?.catch(() => {});
    else if (navigator.clearAppBadge) navigator.clearAppBadge()?.catch(() => {});
  } catch {
    // no badge support
  }
  if (n !== lastNeeds) {
    $("announce").textContent = n ? `${n} ${n === 1 ? "task needs" : "tasks need"} you` : "";
    lastNeeds = n;
  }
}

// ---------- Fetching ----------

// Whether that PC still has the token it had when a call went out: paired again meanwhile, what the call says about
// tokens is about the pairing before.
const holdsToken = (pc) => state.pcs.some((p) => p.key === pc.key && p.token === pc.token);

// An API call with the PC's token as it is now in the store, falling back to the old token while a rotation is
// unconfirmed (lib/tokens.mjs). Whatever that settles is kept.
function authed(fn) {
  return async (pc0, ...args) => {
    const pc = state.pcs.find((p) => p.key === pc0.key) || pc0;
    const { result, patch } = await tokens.callWithToken(pc, (token) => fn({ ...pc, token }, ...args));
    if (patch && holdsToken(pc)) {
      state = store.updatePc(state, pc.key, patch);
      persist();
    }
    return result;
  };
}
const pcApi = {
  status: authed(api.status), setMe: authed(api.setMe), devices: authed(api.devices),
  removeDevice: authed(api.removeDevice), testPush: authed(api.testPush), answer: authed(api.answer),
  network: authed(api.network),
};

let askCount = 0;
const QUICK_MS = 3000; // a call that failed this fast met no network, not a PC that is off
const AGAIN_MS = 1500;

// Asks one PC. Resolves to true when it answered, false when it didn't, and to a function when the call was lost at
// once: a phone that wakes up or changes network loses the calls that are out. Nothing is said about that PC then,
// until it is asked once more (askRound) or the function is called: it gave no answer.
async function fetchPc(pc, again = false) {
  const ask = ++askCount, askedAt = Date.now();
  // Two calls to one PC can be out at once (refresh, `now`): only the later one counts, and none for a PC removed since.
  const counts = () => state.pcs.some((p) => p.key === pc.key) && !((live.get(pc.key) || {}).ask > ask);
  try {
    const raw = await pcApi.status(pc);
    if (!counts()) return true;
    const now = Date.now();
    const status = normalizeStatus(raw);
    if ((live.get(pc.key) || {}).error === "offline") netSync(); // it was off or closed: it may know of apps this device lacks
    const was = live.get(pc.key) || {}, q = status.quefix;
    live.set(pc.key, { status, fetchedAt: now, okAt: now, error: "", fresh: true, ask, askedAt, off: was.off, offAt: was.offAt,
      gaps: q ? scanGaps(was.gaps || [], was.status?.quefix?.scannedAt, q.scannedAt) : [] });
    for (const t of status.tasks) followStep(`${pc.key}/${t.id}`, t);
    if (q && (!was.offAt || since(was.offAt) > CLOCK_MS)) askClock(pc, q.scannedAt);
    const patch = {};
    if (status.device.name && status.device.name !== pc.name) patch.name = status.device.name;
    if (!pc.pc && status.device.id) patch.pc = status.device.id;
    if (pc.refused || pc.back) Object.assign(patch, { refused: false, back: false, noAt: 0 }); // it knows this device: a reset later on is asked about anew (network.mayRepair)
    // A PC that says which alert key it signs with now (1.2): kept for it, and alerts set up again after this round.
    const keyPatch = push.keyFromStatus(state.pcs, pc.key, raw);
    if (keyPatch) {
      const was = push.alertKey(state.pcs);
      Object.assign(patch, keyPatch);
      const now2 = push.alertKey(state.pcs.map((p) => (p.key === pc.key ? { ...p, ...keyPatch } : p)));
      if (was && state.subKey && !push.keysEqual(was, now2)) keyChangedOn = pcName(pc); // (only news to someone who had alerts on)
      keysMoved = true;
    }
    if (Object.keys(patch).length) {
      state = store.updatePc(state, pc.key, patch);
      persist();
    }
    const cur = state.pcs.find((p) => p.key === pc.key);
    if (cur && cur.nameOwed) sendName(cur);
    if (cur && !unsaved && tokens.shouldRotate(cur, now)) rotateToken(cur);
    return true;
  } catch (e) {
    const error = e.kind || "http";
    const say = () => {
      if (counts()) live.set(pc.key, { ...(live.get(pc.key) || {}), error, ask, askedAt });
      return false;
    };
    const quick = error === "offline" && navigator.onLine !== false && Date.now() - askedAt < QUICK_MS;
    return quick && !again && counts() && !(live.get(pc.key) || {}).error ? say : say();
  }
}

// How far a TabGod's clock is from this device's (lib/status.mjs clockOff), so that a wrong clock on either side never
// makes an old QueFix reading look new, or a new one old. Asked again every minute: a clock can be set meanwhile.
const CLOCK_MS = 60_000;
async function askClock(pc, scannedAt) {
  const askedAt = Date.now();
  let seen = null;
  try {
    seen = ((await pcApi.devices(pc)).devices || []).find((d) => d.me)?.last_seen;
  } catch {
    // it doesn't say: the clocks are taken as right
  }
  const l = live.get(pc.key), now = Date.now();
  if (!l) return;
  // Without its word: what was known before, else nothing better than the clocks as they are.
  const off = seen || l.off == null ? clockOff(seen, askedAt, now, scannedAt) : l.off;
  live.set(pc.key, { ...l, off, offAt: now });
  drawSoon();
}

// Every PC once. A lost call is made again a moment later, on its own, so that one PC never holds up the others. Not for
// a PC that hasn't answered since the app opened when another one just did: the network is there, that PC is off.
async function askRound() {
  let reached = false;
  const lost = [];
  await Promise.all(state.pcs.map(async (pc) => {
    const r = await fetchPc(pc);
    if (typeof r === "function") return void lost.push([pc, r]);
    reached ||= r;
    drawSoon();
  }));
  const again = lost.filter(([pc, say]) => !reached || live.get(pc.key)?.fresh || say()).map(([pc]) => pc);
  if (!again.length) return;
  setTimeout(async () => {
    await Promise.all(again.map((pc) => fetchPc(pc, true).then(drawSoon)));
    checkReach(); // why, for all of them at once
  }, AGAIN_MS);
}

// Asked with the token that just worked. A lost answer leaves the old token in use; it is asked again later.
async function rotateToken(pc) {
  const now = Date.now();
  state = store.updatePc(state, pc.key, { rotateTriedAt: now });
  try {
    const r = await api.rotate(pc);
    if (!holdsToken(pc)) return;
    state = store.updatePc(state, pc.key, tokens.afterRotate(pc, r, Date.now()));
  } catch (e) {
    if (e.kind === "http" && e.status === 404 && holdsToken(pc)) state = store.updatePc(state, pc.key, tokens.afterRotate(pc, null, Date.now()));
  }
  // A new token this device can't keep is never used: the PC takes the old one until it is.
  if (!persist() && !holdsToken(pc)) state = store.updatePc(state, pc.key, { token: pc.token, oldToken: "", rotatedAt: pc.rotatedAt, rotateTriedAt: now });
}

// Each PC shows as it answers: one that is off (7 s until its call gives up) never holds up the others. Answers that
// come close together are drawn together, so the cards settle in one move.
const DRAW_MS = 250;
let drawTimer = 0;
function drawSoon() {
  if (!drawTimer) {
    drawTimer = setTimeout(() => {
      drawTimer = 0;
      render();
    }, DRAW_MS);
  }
}

// One round at a time. `now`: something has just changed (an answer, an alert, a new PC), so a round that is out may
// have asked before it, or be held up by a PC that is off: every PC is asked again without waiting for it.
let refreshing = null;
async function refresh(now = false) {
  if (refreshing && now) return Promise.all([refreshing, askRound().then(drawSoon)]);
  if (!refreshing) {
    refreshing = askRound().then(() => {
      refreshing = null;
      asked = true;
      clearTimeout(drawTimer);
      drawTimer = 0;
      persistLast();
      render();
      if (keysMoved) {
        keysMoved = false;
        syncAlerts({ again: true });
      } else if (alertsNow === "on" && needsResync() && (since(lastSync) > RESYNC_MS || untoldIsBack())) syncAlerts();
      checkReach();
    });
  }
  return refreshing;
}

// Why the PCs that didn't answer can't be reached: no network here, no PC answers at all, that PC or its app off, or
// its app answering slowly. Asks each of them GET /v1/hello (no token) after the list is shown, then shows the
// reason under each. One check at a time.
let reaching = null;
let reachAgain = false; // a PC may have failed since the look that is going on began
function checkReach() {
  if (reaching) {
    reachAgain = true;
    return reaching;
  }
  const failed = state.pcs.filter((p) => (live.get(p.key) || {}).error === "offline");
  if (!failed.length) {
    if (reachWhy.size) {
      reachWhy = new Map();
      drawReach();
    }
    return null;
  }
  reaching = (async () => {
    const online = navigator.onLine !== false;
    const hello = new Map();
    if (online) {
      await Promise.all(failed.map(async (p) => {
        try {
          await api.hello(p.url);
          hello.set(p.key, true);
        } catch {
          hello.set(p.key, false);
        }
      }));
    }
    const apps = state.pcs.map((p) => {
      const l = live.get(p.key) || {};
      // Any answer counts, a refusal too: only "offline" is no answer at all.
      return { key: p.key, pc: machineOf(p) || pcName(p), ok: l.error !== "offline", hello: hello.has(p.key) ? hello.get(p.key) : null };
    });
    reachWhy = setup.reachCauses({ online, apps });
    drawReach();
  })().finally(() => {
    reaching = null;
    if (reachAgain) {
      reachAgain = false;
      checkReach();
    }
  });
  return reaching;
}

// Why PCs are silent has changed: every screen that says so.
function drawReach() {
  renderList();
  if (detailOf) renderDetail();
  redrawAlert();
}

function startPolling() {
  stopPolling();
  refresh(true); // (a round from before the phone slept can still be out: it says nothing about now)
  pollTimer = setInterval(refresh, POLL_MS);
}

function stopPolling() {
  clearInterval(pollTimer);
  pollTimer = 0;
}

// ---------- The owner's other apps (1.3) ----------

// After one pairing, every Let Me Know app on the owner's PCs adds itself (lib/network.mjs): right after a pairing,
// on open, when the page is looked at again, when a PC comes back, and every 2 minutes while open. One sync at a time;
// one asked for meanwhile runs once more after it.
let netRun = null;
let netAgain = false;
let netSoon = 0;
function netSync() {
  if (netRun) {
    netAgain = true;
    return netRun;
  }
  netRun = (async () => {
    do {
      netAgain = false;
      await netRound();
    } while (netAgain);
  })().finally(() => {
    netRun = null;
  });
  return netRun;
}

// Keeps a new pairing, whatever screen is open by now. `nameSent`: this device's name as that PC was given it. Resolves to
// whether it could be saved. A PC with the id of one at another address: that PC renamed, so its old entry goes, or
// another PC made from the same disk image, and then both stay. The old name of a renamed PC is gone from the network, so
// asking there fails at once, every time; a PC that is only off leaves the question unanswered.
function keepPairing(entry, nameSent) {
  const twin = store.sameIdElsewhere(state, entry);
  state = store.upsertPc(state, nameSent === state.deviceName ? entry : { ...entry, nameOwed: true }, !!twin);
  forgetRemoved();
  const ok = persist();
  if (twin) {
    const gone = async () => {
      const at = Date.now();
      return api.hello(twin.url).then(() => false, () => Date.now() - at < QUICK_MS);
    };
    gone().then((yes) => yes && sleep(AGAIN_MS).then(gone)).then((yes) => {
      if (!yes || !state.pcs.some((p) => p.key === twin.key && p.token === twin.token)) return;
      state = store.removePc(state, twin.key);
      forgetRemoved();
      persist();
      render();
    });
  }
  return ok;
}

let netMissed = []; // the owner's apps the last sync couldn't add (lib/network.mjs)
function drawMissed(lines) {
  const box = $("net-missed");
  patchChildren(box, lines.map((t) => el("p", "foot", t)));
  box.hidden = !lines.length;
}

// One hidden app's place in state.hiddenTold (network.tellHidden): null takes it out.
function keepTold(k, v) {
  const told = { ...state.hiddenTold, [k]: v };
  if (!v) delete told[k];
  state = { ...state, hiddenTold: told };
  persist();
}

async function tellHidden(items, skip) {
  if (!state.hidden.length && !Object.keys(state.hiddenTold).length) return;
  const kept = await alerts.listAlerts();
  await network.tellHidden({
    items, hidden: () => state.hidden, told: state.hiddenTold, skip, keep: keepTold,
    hello: api.hello, pairOwn: (url) => api.pairOwn(url, state.deviceName, state.phoneId),
    remove: (url, token) => api.removeDevice({ url, token }, "me"),
    newest: async (app, pc) => (pc && kept.find((a) => a.app === app && a.pc === pc)?.id) || "",
  });
  for (const k of Object.keys(state.hiddenTold)) if (!state.hidden.includes(k)) keepTold(k, null);
}

async function netRound() {
  if (!state.pcs.length) {
    drawMissed([]);
    return tellHidden([], {}); // the last app was removed while its PC was off
  }
  let nameSent = "";
  const held = new Map(state.pcs.map((p) => [p.key, p]));
  const r = await network.syncNetwork({
    pcs: state.pcs, hidden: state.hidden, skip: state.ownSkip, refused: netMissed, now: Date.now(),
    network: pcApi.network,
    // A PC that had this device's id on its forgotten list (a lost phone paired before 1.3) removes it and answers
    // 401: shown at once as any refused token is (Pair again).
    setPhone: (pc) => pcApi.setMe(pc, { phone: state.phoneId }).catch((e) => {
      if (e && e.kind === "token") {
        live.set(pc.key, { ...(live.get(pc.key) || {}), error: "token" });
        render();
      }
      throw e;
    }),
    pairOwn: (url) => api.pairOwn(url, (nameSent = state.deviceName), state.phoneId),
    // Kept exactly as a code pairing is, one by one, so the list fills in as they come.
    stored: async (it, reply) => {
      const k = network.appKey(it.app, it.url);
      if (state.hidden.includes(k)) {
        keepTold(k, { token: reply.token, pc: (reply.pc && reply.pc.id) || "" }); // removed here while it was paired: told so below
        return false;
      }
      const pc = { ...network.pairedEntry({ app: it.app, url: it.url, pc: "", name: "" }, reply), via: "own", phoneSent: true, mine: true };
      keepPairing(pc, nameSent);
      render();
    },
    current: () => ({ pcs: state.pcs, hidden: state.hidden }),
  });
  // (a refusal is about the entry as it was asked: not about one that a pairing by code changed meanwhile)
  const asAsked = (p) => p.token === held.get(p.key)?.token && !p.back === !held.get(p.key).back;
  for (const [key, patch] of r.patches) if (patch.phoneSent || state.pcs.some((p) => p.key === key && asAsked(p))) state = store.updatePc(state, key, patch);
  // Whose PCs these are has a say in the alert key: where that moves it, alerts are set up again with the new one.
  const keyWas = push.alertKey(state.pcs);
  for (const [key, mine] of r.owned) if (state.pcs.some((p) => p.key === key && asAsked(p))) state = store.updatePc(state, key, { mine });
  if (r.patches.length || r.owned.length) persist();
  const keyMoves = keyWas !== push.alertKey(state.pcs);
  if (r.owned.length) { // (it also says why a PC can't send alerts here)
    render();
    renderAlertSettings();
    if (keyMoves && !$("settings").hidden) renderPcList();
    redrawDone();
  }
  if (keyMoves) syncAlerts({ again: true });
  clearTimeout(netSoon);
  if (r.soon) netSoon = setTimeout(() => document.hidden || netSync(), network.BACK_SKIP_MS + 1000);
  netMissed = r.missed;
  drawMissed(network.missedLines(r.missed));
  const why = network.listsNote(r.lists);
  setText($("net-why"), why);
  $("net-why").hidden = !why;
  if (r.added.length || r.repaired.length) {
    if (r.added.length) netNote(network.addedText(r.added));
    if (!$("settings").hidden) renderPcList();
    if (!pollTimer && !document.hidden) startPolling();
    else refresh(true);
    syncAlerts({ again: true });
  }
  await tellHidden(r.items, r.skip); // last: a removal owed to a PC that is off takes a while
  if (JSON.stringify(state.ownSkip) === JSON.stringify(r.skip)) return;
  state = { ...state, ownSkip: r.skip };
  persist();
}

// Show again: each hidden app is asked to pair, and stays under Hidden apps until it did. It may be on no other app's list
// any more, so nothing else would bring it back. Resolves to what to say about those that didn't: "" when all came back.
async function showAgain() {
  while (netRun) await netRun.catch(() => {}); // (a sync may be telling one of them that it is hidden)
  let refused = [];
  netRun = Promise.all(state.hidden.map(async (k) => {
    const app = k.split("|")[0], url = k.slice(app.length + 1), nameSent = state.deviceName;
    try {
      const r = await api.pairOwn(url, nameSent, state.phoneId);
      if (!r || typeof r.token !== "string" || !r.token) throw new api.ApiError("http", 200);
      state = { ...state, hidden: network.unhide(state.hidden, app, url) };
      keepTold(k, null);
      keepPairing({ ...network.pairedEntry({ app, url, pc: "", name: "" }, r), via: "own", phoneSent: true }, nameSent);
    } catch (e) {
      return [e.kind === "offline" ? "offline" : "code", network.hiddenNames([k])[0]];
    }
    return null;
  })).then((all) => (refused = all.filter(Boolean))).finally(() => (netRun = null));
  await netRun;
  const by = (kind) => refused.filter(([k]) => k === kind).map(([, name]) => name); // (as they stand under Hidden apps)
  const no = { offline: by("offline"), code: by("code") };
  netSync();
  render();
  renderPcList();
  refresh(true);
  if (!pollTimer && !document.hidden && state.pcs.length) startPolling();
  syncAlerts({ again: true });
  return [no.offline.length ? `No answer: ${setup.nameList(no.offline)}. Tap Show again when it is on.` : "",
    no.code.length ? `Pair ${setup.nameList(no.code)} again with Add a PC.` : ""].filter(Boolean).join(" ");
}

// The one short notice after apps were added: on the list for a while, then gone by itself.
const NET_NOTE_MS = 15_000;
let netNoteTimer = 0;
function netNote(text) {
  const n = $("net-note");
  n.textContent = text;
  n.hidden = !text;
  clearTimeout(netNoteTimer);
  netNoteTimer = setTimeout(() => {
    n.hidden = true;
  }, NET_NOTE_MS);
}

// Pull to refresh: drag down from the top of the list; the spinner follows the finger.
function setupPull() {
  const pull = $("pull");
  const ARM = 90;
  let y0 = null, dy = 0;
  const settle = () => {
    y0 = null;
    pull.classList.remove("drag", "armed");
    pull.style.removeProperty("--pull");
  };
  addEventListener("touchstart", (e) => {
    settle();
    // (not a finger that scrolls a card on top of the list)
    y0 = scrollY <= 0 && !$("home").hidden && e.touches.length === 1 && state.pcs.length && !e.target.closest("dialog") ? e.touches[0].clientY : null;
    dy = 0;
  }, { passive: true });
  addEventListener("touchmove", (e) => {
    if (y0 == null) return;
    dy = Math.max(0, e.touches[0].clientY - y0);
    pull.classList.add("drag");
    pull.style.setProperty("--pull", `${Math.min(64, dy * 0.5)}px`);
    pull.style.setProperty("--turn", `${Math.min(dy, ARM) * 3}deg`);
    pull.classList.toggle("armed", dy > ARM);
  }, { passive: true });
  addEventListener("touchend", async () => {
    if (y0 == null) return;
    const armed = dy > ARM;
    settle();
    if (!armed) return;
    pull.classList.add("busy");
    await refresh(true); // the person asks now: not only the round that may be out already
    pull.classList.remove("busy");
  });
  // A call or the phone's own swipe takes the finger away: the pull is over, nothing is asked.
  addEventListener("touchcancel", settle);
}

// ---------- Views ----------

// Shows one screen with a short slide (from the right going in, from the left coming back). Each screen's scroll
// position and the control that led away from it are kept, and put back on return.
const scrolls = new Map();
const openers = new Map();
function show(id, back = false) {
  const cur = [...document.querySelectorAll(".view")].find((v) => !v.hidden);
  if (!back) cameBack = 0; // the person went on since: Back counts at once
  if (cur && cur.id !== id) {
    scrolls.set(cur.id, scrollY);
    if (!back) openers.set(cur.id, { node: document.activeElement, inList: listFocus() });
  }
  // What is still being typed (this device's name) counts: not every browser says so once the box is out of sight.
  if (cur && cur.id !== id && ["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) document.activeElement.blur();
  for (const v of document.querySelectorAll(".view")) v.hidden = v.id !== id;
  if (id !== "detail") detailOf = null;
  if (id !== "alert" && id !== "alerts") alertOf = null;
  if (id !== "home") pendingOpen = null; // the person went on: a task still being looked for doesn't pull them back
  else if (listDue) renderList();
  const v = $(id);
  if (cur && cur !== v) {
    v.classList.remove("enter", "enter-back");
    void v.offsetWidth; // restart the animation
    v.classList.add(back ? "enter-back" : "enter");
  }
  scrollTo(0, back || id === "home" ? scrolls.get(id) || 0 : 0);
  if (cur && cur !== v) {
    const from = back ? openers.get(id) : null;
    if (from && from.node.isConnected && v.contains(from.node)) from.node.focus({ preventScroll: true });
    else if (from && from.inList) focusInList(from.inList); // the list was drawn anew meanwhile
    else v.querySelector(".bar button")?.focus({ preventScroll: true });
  }
  if (id !== "add") stopScan();
  if (id === "home" && newsDue && !pendingOpen) showNews();
}

function closeSheet() {
  show("home", true);
  render();
}

function message(text, ok = false) {
  const m = $("add-msg");
  m.textContent = text;
  m.classList.toggle("ok", ok);
  m.hidden = !text;
  $("add-report").hidden = true; // (a pairing that failed shows it: doPair)
  $("type-note").hidden = !!text && !ok; // (the error says what to type)
  if (!text) for (const id of ["f-address", "f-code"]) $(id).removeAttribute("aria-invalid");
  if (text) m.scrollIntoView({ block: "nearest" });
}

// ---------- Dialogs ----------

function openDialog(d, modal = true) {
  if (d.open) return;
  if (modal && d.showModal) d.showModal();
  else if (d.show) d.show();
  else d.setAttribute("open", "");
}

function closeDialog(d) {
  if (!d.open && !d.hasAttribute("open")) return;
  if (d.close) d.close();
  else d.removeAttribute("open");
}

// A question or a notice in the app's own card: resolves true for yes, false for Cancel, Esc or back. `no: ""` leaves
// one button (a notice).
let asking = null;
let askShownAt = 0; // since when the question is there: the second tap of a double tap on Remove is not a yes
function ask({ title, text, yes = "OK", no = "Cancel", danger = false }) {
  endAsk(false);
  $("ask-title").textContent = title;
  $("ask-text").textContent = text;
  $("ask-yes").textContent = yes;
  $("ask-yes").classList.toggle("danger", danger);
  $("ask-no").textContent = no;
  $("ask-no").hidden = !no;
  askShownAt = no ? Date.now() : 0;
  return new Promise((resolve) => {
    asking = resolve;
    openDialog($("ask"));
  });
}
function endAsk(answer) {
  const done = asking;
  asking = null;
  closeDialog($("ask"));
  done?.(answer);
  if (notices.length) setTimeout(nextNotice, 0);
}
// A notice waits for a question that is open: it never takes the place of the button a finger is on its way to.
const notices = [];
function tell(title, text) {
  notices.push({ title, text, no: "" });
  nextNotice();
}
function nextNotice() {
  if (!asking && notices.length) ask(notices.shift());
}

function setupDialogs() {
  $("ask-yes").addEventListener("click", () => settled(askShownAt) && endAsk(true));
  $("ask-no").addEventListener("click", () => endAsk(false));
  // Esc, or the phone's back. (The event comes a moment late: another question may be open by then.)
  $("ask").addEventListener("close", () => {
    if (!$("ask").open) endAsk(false);
  });
  $("whatsnew-ok").addEventListener("click", () => closeDialog($("whatsnew")));
}

// ---------- Alerts ----------

function permission() {
  return "Notification" in window ? Notification.permission : "denied";
}

function ios() {
  return /iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

async function registration() {
  if (!swReady) return null;
  const reg = await swReady;
  if (!reg) return null;
  // subscribe() needs an active worker: on the very first open it may still be installing.
  return Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(reg), 8000))]);
}

// Alerts are off only because the alert key moved since this device last subscribed (push.needsTurningOnAgain), or a
// PC's new key changed this device's alert key and subscribing again outside a tap didn't work.
function turnOnAgain() {
  return alertsNow === "off" && (!!keyChangedOn || push.needsTurningOnAgain({ st: alertsNow, subKey: state.subKey, pcs: state.pcs }));
}

// The PCs that send with this device's key, but not to the push address it has now.
function oldAddressPcs() {
  if (!knownEndpoint) return [];
  const key = push.alertKey(state.pcs);
  return state.pcs.filter((p) => p.vapid && push.keysEqual(p.vapid, key) && p.pushEndpoint !== knownEndpoint);
}
// A test alert was taken by the alert service and never came: { endpoint, at }. It is about that address, until an alert
// does come (arrivedAt) or the address is another one.
let arrivedAt = 0;
const alertsLost = () => !!state.lost && state.lost.endpoint === knownEndpoint && !(past(arrivedAt) >= state.lost.at);
// An alert came at `at`: whatever was wrong isn't any more.
function noteArrival(at) {
  if (!(past(at) > past(arrivedAt)) && !state.lost) return;
  arrivedAt = Math.max(past(at), past(arrivedAt));
  if (state.lost && arrivedAt >= state.lost.at) {
    state = { ...state, lost: null, repaired: "" };
    persist();
  }
  renderAlertSettings();
}
const needsResync = () => oldAddressPcs().length > 0;
// PCs that couldn't be told this device's push address: { since: the first try that failed, kind, sure }. One lost call
// is no news: it is tried again after UNTOLD_MS, and only a PC that couldn't be told then either (sure) says so on its card.
let untold = new Map();
const UNTOLD_MS = 3000;
function noteUntold(failed) {
  const now = Date.now(), before = untold;
  untold = new Map(failed.map(([key, kind]) => {
    const since = before.get(key)?.since ?? now;
    return [key, { since, kind, sure: now - since >= UNTOLD_MS }];
  }));
  if ([...untold.values()].some((u) => !u.sure)) setTimeout(() => document.hidden || syncAlerts({ again: true }), UNTOLD_MS);
  if (before.size || untold.size) render();
}
// One that gave no answer then, and has answered since: it is told now.
const untoldIsBack = () => [...untold].some(([key, u]) => u.kind === "offline" && (live.get(key)?.okAt || 0) > lastSync);

// Keeps alerts on (see push.keepAlertsOn) and shows the result. One at a time. Options: `again` waits for one
// already going and then runs once more (a new pairing or a tap must not be answered by a run that started before
// it); `check` also asks each PC whether it still has the subscription (on open); `fromTap` shows a failure (a quiet
// run that couldn't subscribe just leaves the Turn on alerts button).
// `renew`: the push service said this device's address is dead, so a new one is made.
function syncAlerts({ again = false, check = false, fromTap = false, renew = false } = {}) {
  if (syncing && again) return syncing.then(() => syncAlerts({ again: true, check, fromTap, renew }));
  if (!syncing) {
    syncing = (async () => {
      const away = hides;
      const reg = supported === "ok" ? await registration() : null;
      // Alerts blocked and allowed again (in the phone's Settings): the address from before is dead, whatever is said of it.
      const blocked = supported === "ok" && permission() === "denied";
      if (blocked && !state.wasBlocked && state.pcs.length) {
        state = { ...state, wasBlocked: true };
        persist();
      }
      const anew = renew || (!!state.wasBlocked && permission() === "granted");
      const was = new Map(state.pcs.map((p) => [p.key, p.pairedAt]));
      const r = await push.keepAlertsOn({ permission: permission(), reg, pcs: state.pcs, setMe: pcApi.setMe,
        devices: check ? pcApi.devices : null, subKey: state.subKey, resent: state.resent, renew: anew, now: Date.now(), online: internetHere });
      // (a PC paired again meanwhile has a new device entry, without the address: it is told at the next sync)
      for (const [key, patch] of r.patches) {
        if (state.pcs.some((p) => p.key === key && p.pairedAt === was.get(key))) state = store.updatePc(state, key, patch);
      }
      // A PC that dropped this device's address and couldn't be given it again: still to be told (oldAddressPcs).
      const dropped = r.sub ? state.pcs.filter((p) => p.pushEndpoint === r.sub.endpoint && r.failed.some(([key]) => key === p.key)) : [];
      for (const p of dropped) state = store.updatePc(state, p.key, { pushEndpoint: "" });
      // The key the subscription is made with now (1.3): when the PCs' key moves, the subscription follows it.
      const keyMoved = !!r.sub && !r.error && !!r.key && !push.keysEqual(state.subKey, r.key);
      if (keyMoved) state = { ...state, subKey: r.key };
      const again = r.resent && JSON.stringify(r.resent) !== JSON.stringify(state.resent);
      if (again) state = { ...state, resent: r.resent };
      const settled = anew && !!r.sub && !r.error;
      if (settled) state = { ...state, wasBlocked: false, lost: null };
      if (r.patches.length || dropped.length || keyMoved || again || settled) persist();
      else keepBook();
      // The phone was locked meanwhile, and the browser with it: that is no answer about alerts. Asked again.
      if (r.error === "stuck" && (document.hidden || hides !== away)) {
        setTimeout(() => document.hidden || syncAlerts(), 0);
        return r;
      }
      alertError = fromTap || !r.error || r.error === "stuck" ? r.error : alertError === "stuck" ? "" : alertError;
      if (r.error === "stuck") setTimeout(() => document.hidden || syncAlerts(), STUCK_MS);
      if (r.sub && !r.error) keyChangedOn = "";
      lastSync = Date.now();
      alertsKnown = true;
      await refreshAlerts(reg, r.sub);
      noteUntold(r.sub ? r.failed.filter(([, kind]) => kind !== "token") : []); // (a refused token has its own words)
      return r;
    })().finally(() => {
      syncing = null;
    });
    // A PC refused the subscription for its key (409 "key"): its key is kept now, so once more with the right one.
    if (!rekeying) {
      syncing.then((r) => {
        if (r && r.rekeyed && r.rekeyed.length) {
          rekeying = true;
          render();
          syncAlerts({ again: true, fromTap }).finally(() => {
            rekeying = false;
          });
        }
      });
    }
  }
  return syncing;
}
let rekeying = false;

// Whether the internet is there, not only a Wi-Fi: this app's own site answers. (A HEAD call: the worker answers GET from
// what it keeps.)
const internetHere = async () => navigator.onLine !== false
  && push.within(fetch("./", { method: "HEAD", cache: "no-store" }), 5000).then(() => true, () => false);

let hides = 0; // how often the page went out of sight
const STUCK_MS = 15_000; // the browser gave no answer about alerts: asked again after this

async function refreshAlerts(reg = swReg, sub) {
  if (sub === undefined || (sub === null && !alertError)) {
    sub = null;
    if (!alertsKnown) drawAlerts(null); // until it has said so
    try {
      if (reg && supported === "ok") {
        sub = await push.within(reg.pushManager.getSubscription());
        alertsKnown = true;
      }
      if (alertError === "stuck") alertError = "";
    } catch (e) {
      sub = null;
      alertsKnown = true;
      if (e && e.stuck) alertError = "stuck";
    }
  }
  drawAlerts(sub);
}

function drawAlerts(sub) {
  knownEndpoint = sub ? sub.endpoint : "";
  alertsNow = push.alertsState({ supported, permission: permission(), sub, pcs: state.pcs, stuck: alertError === "stuck", known: alertsKnown });
  renderAlertStep();
  renderAlertSettings();
  redrawDone();
  // (the alerts step above the list is drawn or gone by now, and it moved what is under it)
  if (leftAt && alertsNow !== "checking") {
    toPlace();
    leftAt = 0;
  }
}

// The tap on any "Turn on alerts" button: asks and subscribes straight away (inside the tap), then tells every PC.
function turnOnAlerts(btn) {
  checkWorker();
  const { asked, subscribed } = push.startInTap({ N: window.Notification, reg: swReg, key: push.alertKey(state.pcs) });
  if (btn) {
    btn.disabled = true;
    btn.dataset.text = btn.textContent;
    btn.textContent = "Turning on…";
  }
  return holding(Promise.all([asked, subscribed]).then(() => syncAlerts({ again: true, fromTap: true }))).finally(() => {
    drawDoneAlerts();
    if (btn && btn.isConnected) {
      btn.disabled = false;
      btn.textContent = btn.dataset.text;
      if (btn.id === "push-btn") renderAlertSettings();
    }
  });
}

// ---------- The test alert, and a new address ----------
// The alert service takes an alert for an address that is dead, and nothing comes. So the test is over only when the
// worker says that it came (setupWorker), and Repair makes a new address and gives it to every PC.
const ARRIVE_MS = 20_000; // from the PC's answer on
const QUIET_MS = 7000;
let testRun = 0; // the test that is waited for: a later one, or Repair, takes its place
let repairOwed = null; // what Repair said while PCs still lack the new address: { endpoint, button, untold, refused }, their keys
let testCame = null; // called with each test alert that comes

function testSays(text, ok = false) {
  repairOwed = null;
  const m = $("test-msg");
  m.textContent = text;
  m.classList.toggle("warn", !ok);
  m.hidden = !text;
  drawFoot();
}

// What alerts are for, or how to get them. It makes room for a test that went wrong.
function drawFoot() {
  const m = $("test-msg");
  $("push-foot").hidden = alertsNow === "on" && (alertsLost() || (!m.hidden && m.classList.contains("warn")));
}

// Which PC sends the test: one whose alerts can reach this device, best one that answers and has its address.
function testPc() {
  const key = push.alertKey(state.pcs);
  const ours = state.pcs.filter((p) => p.vapid && push.keysEqual(p.vapid, key));
  const ready = (p) => !!p.pushEndpoint && p.pushEndpoint === knownEndpoint, works = (p) => !live.get(p.key)?.error;
  return ours.find((p) => ready(p) && works(p)) || ours.find(works) || ours.find(ready) || ours[0] || null;
}

async function sendTest() {
  const pc = testPc();
  if (!pc) return;
  if (navigator.onLine === false) return testSays(setup.NO_NET);
  const b = $("test-btn"), run = ++testRun, since = Date.now(), at = knownEndpoint;
  const here = () => run === testRun;
  const came = new Promise((resolve) => {
    testCame = (d) => d.app === pc.app && (!d.pc || !pc.pc || d.pc === pc.pc) && resolve(true);
  });
  // (the worker's word can get lost; what it kept can't)
  const comes = async () => (await Promise.race([came, sleep(ARRIVE_MS).then(() => false)]))
    || (await alerts.listAlerts()).some((a) => a.kind === "test" && a.app === pc.app && a.got >= since);
  const arrived = () => {
    testSays(`Test alert arrived from ${pcName(pc)}.`, true);
    noteArrival(Date.now());
  };
  b.disabled = true;
  b.textContent = "Sending…";
  testSays("");
  try {
    // It can come before the PC says how it went. A PC that says nothing for a while is asked whether it is there at all.
    const sentIt = pcApi.testPush(pc);
    const off = sleep(QUIET_MS).then(() => api.hello(pc.url)).then(() => new Promise(() => {}));
    off.catch(() => {});
    if ((await Promise.race([came, sentIt, off])) === true) return void (here() && arrived());
    b.textContent = "Sent";
    if (here()) testSays("Waiting for it to arrive…", true);
    const ok = await comes();
    if (!here()) return;
    if (ok) return void arrived();
    if (at !== knownEndpoint) return void testSays("This device has a new alert address. Send another test alert.");
    testSays("");
    state = { ...state, lost: { endpoint: at, at: since, again: state.repaired === at } };
    persist();
    renderAlertSettings();
  } catch (e) {
    b.textContent = "Failed";
    const why = setup.testFailed(e, { device: pcName(pc), app: pc.app });
    if (here()) testSays(why.text);
    if (e.kind === "offline") comes().then((ok) => ok && here() && arrived()); // (only its answer was lost)
    if (why.resend) {
      state = store.updatePc(state, pc.key, { pushEndpoint: "" });
      persist();
    }
    if (why.resend || why.renew) syncAlerts({ again: true, renew: !!why.renew });
    await sleep(2500);
  } finally {
    b.textContent = "Send";
    b.disabled = false;
  }
}

async function repairAlerts() {
  const b = $("repair-btn");
  testRun++;
  testSays("");
  await busy(b, "Repairing…", async () => {
    const r = await syncAlerts({ again: true, fromTap: true, renew: true });
    const error = r && r.sub ? r.error : (r && r.error) || "subscribe";
    if (!error) {
      state = { ...state, repaired: r.sub.endpoint }; // a test that is lost at this one too: Repair is no help
      persist();
    }
    const pcs = (test) => ((r && r.failed) || []).filter(([, kind]) => test(kind)).map(([key]) => state.pcs.find((p) => p.key === key)).filter(Boolean);
    const untold = pcs((kind) => kind !== "token"), refused = pcs((kind) => kind === "token");
    if (error) return testSays(...setup.repaired({ error, button: $("repair-row").hidden ? $("push-btn").textContent : "Repair" }));
    repairSays({ endpoint: r.sub.endpoint, untold: untold.map((p) => p.key), refused: refused.map((p) => p.key) });
  });
  renderAlertSettings();
}

// What Repair did, said again as the PCs it couldn't tell get the new address (or are removed).
function repairSays(owed) {
  const still = (keys) => state.pcs.filter((p) => keys.includes(p.key) && p.pushEndpoint !== owed.endpoint);
  const untold = still(owed.untold), refused = still(owed.refused);
  testSays(...setup.repaired({ untold: untold.map(pcName), refused: refused.map(pcName), told: state.pcs.filter((p) => p.pushEndpoint === owed.endpoint).length }));
  if (untold.length || refused.length) repairOwed = { endpoint: owed.endpoint, untold: untold.map((p) => p.key), refused: refused.map((p) => p.key) };
}

function steps(items) {
  const ol = el("ol", "steps");
  for (const parts of items) {
    const li = el("li");
    for (const p of parts) li.append(typeof p === "string" ? document.createTextNode(p) : p);
    ol.append(li);
  }
  return ol;
}

// The full-width step shown while alerts are off, saying exactly what to do. null when there's nothing to do.
function alertStep(st) {
  const device = guessDeviceName(navigator.userAgent, navigator.maxTouchPoints || 0);
  const here = device === "This device" ? "this device" : `this ${device}`;
  const box = el("div", "card alert-step");
  const head = el("div", "alert-head");
  const icon = el("span", "alert-icon");
  icon.append(svg(BELL));
  head.append(icon);
  const title = el("h2", null);
  head.append(title);
  box.append(head);
  if (st === "install") {
    title.textContent = `Get alerts on ${here}`;
    const share = el("span", "inline-icon");
    share.append(svg(SHARE));
    share.setAttribute("aria-label", "the Share button");
    share.setAttribute("role", "img");
    box.append(steps([
      ["Tap Share ", share, device === "iPad" ? " at the top of Safari." : " at the bottom of Safari. If it isn't there, tap ••• first."],
      ["Choose ", el("b", null, "Add to Home Screen"), ", then ", el("b", null, "Add"), "."],
      ["Open Let Me Know from your Home Screen, pair your PCs there and tap ", el("b", null, "Allow"),
        " when it asks about alerts."],
    ]));
    box.append(el("p", "alert-note", "Alerts only work in the Home Screen app. It keeps its own list of PCs, apart from Safari's."));
    return box;
  }
  const failed = alertError === "network" ? setup.NO_NET : setup.alertsFailed(onHomeScreen() && device !== "This device");
  if (st === "off" && turnOnAgain()) {
    // Alerts were on, and the alert key moved: one line and a button that subscribes again inside the tap.
    box.classList.add("again");
    title.textContent = "Alerts need turning on again";
    const b = button("Turn on", "btn small", () => turnOnAlerts(b));
    head.append(b);
    if (alertError) box.append(el("p", "alert-error", failed), reportButton("alerts"));
    return box;
  }
  if (st === "stuck") {
    title.textContent = "Alerts can't be checked";
    box.append(el("p", "alert-text", setup.STUCK));
    const b = button("Try again", "btn wide big", () => turnOnAlerts(b));
    box.append(b, reportButton("alerts"));
    return box;
  }
  if (st === "off") {
    title.textContent = "Turn on alerts";
    box.append(el("p", "alert-text", "Get an alert when a PC needs you, a run finishes or stops, a profile gets near the front of its queue, or a PC goes quiet mid-run."));
    if (alertError) box.append(el("p", "alert-error", failed));
    const b = button("Turn on alerts", "btn wide big", () => turnOnAlerts(b));
    box.append(b);
    if (alertError) box.append(reportButton("alerts"));
    return box;
  }
  if (st === "blocked") {
    title.textContent = "Alerts are blocked";
    box.append(el("p", "alert-text", setup.blockedText(device, onHomeScreen())), reportButton("alerts"));
    return box;
  }
  if (st === "old") {
    title.textContent = "Alerts need a newer iOS";
    box.append(el("p", "alert-text", `Update ${here} to iOS 16.4 or later in Settings, General, Software Update.`));
    return box;
  }
  if (st === "none") {
    title.textContent = "No alerts in this browser";
    box.append(el("p", "alert-text", setup.NO_ALERTS));
    return box;
  }
  return null;
}

function renderAlertStep() {
  const slot = $("alert-step");
  const box = state.pcs.length || alertsNow === "install" ? alertStep(alertsNow) : null;
  if (box && slot.firstElementChild && slot.firstElementChild.isEqualNode(box)) return; // the same: its button stays
  slot.replaceChildren(...(box ? [box] : []));
  slot.hidden = !box;
}

// ---------- Add a PC ----------

function knownSuffix() {
  for (const p of state.pcs) {
    const s = tailnetSuffix(p.url);
    if (s) return s;
  }
  return "";
}

let typedFrom = false; // the pairing came from the typed form (errors go back there)

// The Done step after pairing closes itself after a moment, unless something else has happened since (a tap there,
// another screen, another pairing).
const DONE_CLOSE_MS = 2000;
let doneTimer = 0;
function closeDoneSoon() {
  clearTimeout(doneTimer);
  doneTimer = setTimeout(() => {
    if (!$("add").hidden && !$("done-step").hidden) goBack();
  }, DONE_CLOSE_MS);
}
function keepDone() {
  clearTimeout(doneTimer);
}

function addStep(name) {
  if (name !== "done-step") keepDone();
  if (name !== "scan-step") stopScan(); // the camera is on only while its picture shows
  for (const id of ["scan-step", "type-form", "confirm-step", "done-step"]) $(id).hidden = id !== name;
  document.querySelector("#add [data-close]").textContent = name === "done-step" ? "Close" : "Cancel";
}

// push false: back or forward landed here (the entry is there already). Called as a click handler too (an event).
async function openAdd(push = true, back = false) {
  if (detailOf) detailOf = null;
  show("add", back === true);
  if (push !== false) remember("add");
  message("");
  leavePairing();
  $("add-tip").hidden = supported !== "install";
  addStep("scan-step");
  $("scan-note").textContent = "Point the camera at the app’s QR code on the PC. In its Settings, look for phone alerts, then Pair a phone.";
  await startCamera();
}

async function startCamera() {
  const run = ++scanRun;
  // The camera can take a moment to start (or fail): by then the sheet may be closed or on another step.
  const current = () => run === scanRun && !$("add").hidden && !$("scan-step").hidden;
  try {
    const s = await startScan($("scan-video"), (text) => {
      const p = parsePairing(text);
      if (!p) {
        $("scan-note").textContent = "That isn't a Let Me Know code. Use the QR code in the Settings of Sign Me Up, TabGod or AnyPhone.";
        return false;
      }
      confirmPair(p);
      return true;
    }, current);
    if (current()) scanner = s;
    else s.stop();
  } catch (e) {
    if (!current()) return;
    showTyped(e.message === "camera"
      ? "The camera isn't available. Allow it in Settings, or type the address and code shown under the QR code."
      : "Type the address and code shown under the QR code on the PC.");
  }
}

let scanRun = 0; // the latest camera start; an older one that finishes late is dropped

function stopScan() {
  scanRun++;
  if (scanner) scanner.stop();
  scanner = null;
}

function showTyped(note) {
  stopScan();
  addStep("type-form");
  $("type-note").textContent = note || "Type the address and code shown under the QR code on the PC.";
}

// After a scan: which PC this is, and one tap to pair (that tap also asks for alerts).
let scanned = null;
function confirmPair(p) {
  stopScan();
  leavePairing();
  scanned = p;
  const who = $("confirm-who");
  const line = el("div", "detail-line");
  line.append(appBadge(p.app || appFromUrl(p.url)), el("span", "detail-device", p.name || "This PC"));
  who.replaceChildren(line, addressText(p.url));
  message("");
  $("confirm-btn").dataset.label = p.name ? `Pair with ${p.name}` : "Pair";
  $("confirm-btn").textContent = $("confirm-btn").dataset.label;
  codeUsed(false);
  addStep("confirm-step");
  $("confirm-btn").focus();
}

// A scanned code that didn't work never will: another one is the way on, not the same button again.
function codeUsed(yes) {
  $("confirm-btn").hidden = $("confirm-foot").hidden = yes;
  $("rescan-btn").className = yes ? "btn wide big" : "link";
}

function pairTap(p, fromTyped) {
  // The tap itself asks for alerts and, when the shared key is known from a PC paired before, subscribes: iOS does
  // both only inside a tap, and the pairing's network call comes first. The new PC gets the subscription after.
  const key = push.alertKey(state.pcs);
  const start = supported === "ok" ? push.startInTap({ N: window.Notification, reg: swReg, key })
    : { asked: Promise.resolve(permission()), subscribed: Promise.resolve(null) };
  start.inTap = supported === "ok" && !!swReg && !!key;
  typedFrom = fromTyped;
  holding(doPair(p, start));
}

function pairBusy(on) {
  for (const id of ["pair-btn", "confirm-btn"]) {
    const b = $(id);
    b.disabled = on;
    b.textContent = on ? "Pairing…" : b.dataset.label || "Pair";
  }
}

// Each pairing is one run. One that is left (another code, another screen) still keeps its PC when it goes through, and
// says so on the list, but the steps on the screen belong to the next one by then.
let pairRun = 0;
function leavePairing() {
  pairRun++;
  pairBusy(false);
}

// The first PC's Done step: a test alert, so that nobody finds out later that none arrive. Settings says what came of it,
// with Repair under it, and takes this step's place: Back goes to the list.
function testFromDone() {
  openSettings(false);
  try {
    history.replaceState(nav.entryFor("settings"), "");
  } catch {
    // no history here
  }
  holding(sendTest());
}

let doneOf = null; // the PC on the Done step: { name, app, kept, first }
const donePcs = () => state.pcs.filter((p) => network.appKey(p.app, p.url) === doneOf.app);
// Whether its alerts can't come here. Asked each time: whose it is, it may say only after this step has opened.
const doneOtherKey = () => push.otherKeyPcs(state.pcs).some((x) => network.appKey(x.app, x.url) === doneOf.app);
const doneNow = () => `${alertsNow} ${doneOtherKey()} ${keyWhyText(donePcs())}`;
function redrawDone() {
  if (doneOf && doneOf.drawn !== doneNow() && !$("add").hidden && !$("done-step").hidden) drawDoneAlerts();
}

function drawDoneAlerts() {
  if (!doneOf) return;
  const { name, kept: saved } = doneOf, otherKey = doneOtherKey(), out = [];
  const tryIt = doneOf.first && alertsNow === "on" && !otherKey;
  if (alertsNow === "on" && otherKey) out.push(el("p", "msg warn", setup.keyWarning(name)), keyWhyBox(donePcs(), "done"));
  else if (alertsNow === "on") out.push(el("p", "msg ok", `Alerts are on. ${name} will let you know when it needs you.`));
  else {
    const step = alertStep(alertsNow);
    if (step) out.push(step);
  }
  if (tryIt) out.push(button("Send a test alert", "btn wide big", testFromDone));
  if (!saved) out.unshift(el("p", "msg warn", "This device couldn't save the pairing (its storage is full or blocked), so it is gone when the app closes. Free some space, then pair again."));
  doneOf.drawn = doneNow();
  holdFocus($("done-alerts"), () => $("done-alerts").replaceChildren(...out), () => $("done-btn"));
  $("done-btn").classList.toggle("ghost", !!$("done-alerts").querySelector(".btn:not(.ghost)")); // one main button
  if (tryIt || (alertsNow === "on" && otherKey)) return keepDone();
  // Nothing more to read or do here: back to the list by itself, where the new PC now shows.
  if (saved && alertsNow !== "checking" && (!out.length || (alertsNow === "on" && !otherKey))) closeDoneSoon();
}

async function doPair(p, start) {
  const run = ++pairRun;
  const here = () => run === pairRun && !$("add").hidden;
  message("");
  pairBusy(true);
  doneOf = null;
  let there = false;
  try {
    const nameSent = state.deviceName;
    const send = () => api.pair(p.url, p.code, nameSent, state.phoneId);
    // The first call to a PC's new web address can take longer than the app waits (Tailscale gets the certificate then).
    // One that says who it is after all is asked once more.
    const r = await send().catch(async (e) => {
      there = e.kind === "offline" && await isThere(p.url);
      if (!there || run !== pairRun) throw e;
      return send();
    }).catch(async (e) => {
      const found = p.anyApp && ["code", "offline"].includes(e.kind) && run === pairRun && await pairOtherApp(p, nameSent);
      if (!found) throw e;
      p = found.p;
      return found.r;
    });
    if (!r || typeof r.token !== "string" || !r.token) throw new api.ApiError("http", 200);
    // phoneSent: an app before 1.3 drops the id, so it is sent once more when the app shows it speaks 1.3 (netRound).
    const pc = { ...network.pairedEntry(p, r), via: "code", phoneSent: false };
    const app = pc.app;
    // A pairing by code brings back an app hidden on this device.
    state = { ...state, hidden: network.unhide(state.hidden, pc.app, pc.url) };
    const back = network.comeBack(state.pcs, pc);
    for (const key of back) state = store.updatePc(state, key, { refused: false, back: true, noAt: 0 });
    state = { ...state, ownSkip: {} };
    const first = !state.pcs.length;
    const saved = keepPairing(pc, nameSent);
    pairFault = null;
    netSync();
    if (run === pairRun) {
      pairBusy(false);
      $("f-address").value = $("f-code").value = ""; // the code is used up: the next PC starts with empty boxes
    }
    if (!$("settings").hidden) renderPcList();
    const name = pc.name || "the PC";
    if (!here()) {
      netNote(`Paired with ${name}.`);
      if (!pollTimer && !document.hidden) startPolling();
      else refresh(true);
      await Promise.all([start.asked, start.subscribed]);
      if (supported === "ok") syncAlerts({ again: true, fromTap: start.inTap });
      return;
    }
    $("done-title").textContent = `Paired with ${name}`;
    $("done-text").textContent = `${APP_NAMES[app]} on ${name} now shows here.`;
    $("done-alerts").replaceChildren(el("p", "muted", supported === "ok" ? "Turning on alerts…" : ""));
    $("done-btn").classList.remove("ghost");
    addStep("done-step");
    $("done-btn").focus();
    if (!pollTimer) startPolling();
    else refresh(true);
    await Promise.all([start.asked, start.subscribed]);
    if (supported === "ok") await syncAlerts({ again: true, fromTap: start.inTap });
    else await refreshAlerts();
    if (run !== pairRun) return;
    doneOf = { name, app: network.appKey(pc.app, pc.url), kept: saved, first };
    drawDoneAlerts();
  } catch (e) {
    if (!here()) return void (run === pairRun && pairBusy(false)); // that PC wasn't paired, and nobody waits for it
    const text = e.kind === "offline" ? pairReach(there) : {
      code: `That PC answers, but the code didn't work: it was used already, or it's over 10 minutes old. On the PC, open Pair a phone again for a new one.${p.anyApp ? " Type the address as it stands there, with the number at its end if it has one, like :8443." : ""}`,
      slow: "Too many tries. Wait a minute, then try again.",
      full: "That PC already has 10 devices. Remove one in its Settings first.",
    }[e.kind] || "Pairing didn't work. Make a new code on the PC and try again.";
    if (run !== pairRun) return;
    pairBusy(false);
    if (typedFrom || !scanned) {
      showTyped();
      // A code problem: straight back to the code, ready to type a new one.
      const f = e.kind === "code" ? $("f-code") : e.kind === "offline" ? $("f-address") : null;
      if (f) {
        f.focus({ preventScroll: true });
        f.select();
      }
    } else {
      codeUsed(e.kind === "code");
      addStep("confirm-step");
      if (e.kind === "code") $("rescan-btn").focus();
    }
    message(text);
    pairFault = { at: Date.now(), text };
    $("add-report").hidden = false;
  }
}

// Typed without the number at its end, an address is Sign Me Up's. The code may be another app's on that PC: those that are
// open there are asked too. Resolves to { p, r } of the one that took it, null when none did.
async function pairOtherApp(p, nameSent) {
  const at = OTHER_PORTS.map((port) => `${p.url}:${port}`), open = await Promise.all(at.map(isThere));
  for (const url of at.filter((_, i) => open[i])) {
    try {
      return { p: { ...p, url }, r: await api.pair(url, p.code, nameSent, state.phoneId) };
    } catch {
      // not this one's code either
    }
  }
  return null;
}
const OTHER_PORTS = [8443, 8444]; // TabGod, AnyPhone (PROTOCOL.md)

let pairFault = null; // the last pairing that failed: { at, text } (the text names no PC), for a report

const isThere = async (url) => navigator.onLine !== false && api.hello(url).then(() => true, () => false);

// A pairing that got no answer: whether the address's /v1/hello did (helloOk), and the PCs paired before, say why.
function pairReach(helloOk) {
  const online = navigator.onLine !== false;
  const othersOk = state.pcs.some((p) => {
    const l = live.get(p.key);
    return !!l && (l.error ? l.error !== "offline" : l.fresh);
  });
  return setup.pairReachText({ online, helloOk, othersOk, others: state.pcs.length, here: hereWords() });
}

function setupAdd() {
  $("show-type").addEventListener("click", () => showTyped());
  $("type-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const url = normalizeAddress($("f-address").value, knownSuffix());
    const code = normalizeCode($("f-code").value);
    // The box that is wrong is marked and has the cursor, so the next key puts it right.
    const wrong = (id, text) => {
      message(""); // (the mark of the last try goes)
      message(text);
      $(id).setAttribute("aria-invalid", "true");
      $(id).focus({ preventScroll: true });
    };
    if (!url) return wrong("f-address", "Type the PC's address as shown on the PC, like my‑pc.tail1234.ts.net."); // non-breaking hyphens: the example stays in one piece
    if (!code) return wrong("f-code", "The code has 8 letters and numbers, like K7Q2‑9XMP.");
    scanned = null;
    pairTap({ url, code, app: null, pc: "", name: "", anyApp: /^https:\/\/[^:]+$/.test(url) && !/:\d+\/?$/.test($("f-address").value.trim()) }, true);
  });
  $("confirm-btn").addEventListener("click", () => scanned && pairTap(scanned, false));
  $("rescan-btn").addEventListener("click", () => openAdd());
  $("done-btn").addEventListener("click", goBack);
  $("done-step").addEventListener("pointerdown", keepDone);
  $("done-step").addEventListener("keydown", keepDone);
  $("f-address").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || $("f-code").value) return; // the keyboard's Next: on to the code
    e.preventDefault();
    $("f-code").focus();
  });
  $("f-code").addEventListener("input", (e) => {
    const { value, caret } = codeAsTyped(e.target.value, e.target.selectionStart ?? e.target.value.length);
    if (value === e.target.value) return;
    e.target.value = value;
    e.target.setSelectionRange(caret, caret);
  });
}

// ---------- Settings ----------

function renderAlertSettings() {
  if (repairOwed && repairOwed.endpoint === knownEndpoint) repairSays(repairOwed);
  const st = $("push-state"), btn = $("push-btn"), foot = $("push-foot"), test = $("test-row"), repair = $("repair-row");
  btn.hidden = true;
  test.hidden = true;
  repair.hidden = true;
  btn.disabled = false;
  btn.textContent = alertsNow === "stuck" ? "Try again" : "Turn on";
  const words = {
    on: "Alerts are on", off: "Alerts are off", blocked: "Alerts are blocked", install: "Alerts need the Home Screen app",
    old: "Alerts need iOS 16.4 or later", none: "No alerts in this browser", nopc: "Alerts are off", nokey: "Alerts are off",
    stuck: "Alerts can't be checked", checking: "Checking alerts…",
  };
  st.textContent = words[alertsNow] || "Alerts are off";
  let note = "You get an alert when a PC needs you, a run finishes or stops, a profile gets near the front of its queue, or a PC goes quiet mid-run.";
  if (alertsNow === "off" || alertsNow === "stuck") btn.hidden = false;
  // Checking looks as "on" does, which it nearly always turns out to be: nothing moves then. Its buttons wait.
  const checking = alertsNow === "checking";
  if (alertsNow === "on" || checking) test.hidden = repair.hidden = false;
  for (const b of [$("test-btn"), $("repair-btn")]) {
    if (checking) b.dataset.waits = "1";
    if (b.dataset.waits) b.disabled = checking;
    if (!checking) delete b.dataset.waits;
  }
  if (alertsNow === "stuck") note = setup.STUCK;
  if (alertsNow === "nopc") note = "Pair Sign Me Up, TabGod or AnyPhone first: alerts turn on as you pair.";
  if (alertsNow === "nokey") note = noKeyText(state.pcs);
  if (turnOnAgain()) {
    st.textContent = "Alerts need turning on again";
    note = `The alert key on ${keyChangedOn || "your PCs"} changed. Tap Turn on.`;
  }
  if (alertsNow === "install") note = "In Safari tap Share, then Add to Home Screen, and open Let Me Know from there.";
  if (alertsNow === "blocked") note = ios() ? "Turn them on in Settings, Notifications, Let Me Know." : setup.blockedText(guessDeviceName(navigator.userAgent, navigator.maxTouchPoints || 0), onHomeScreen());
  foot.textContent = note;
  // PCs whose alerts can't reach this device, each in its own amber line apart from the note above.
  const lines = [];
  const lost = alertsNow === "on" && alertsLost();
  if (lost) {
    st.textContent = "Alerts don't arrive";
    lines.push(state.lost.again ? setup.lostAgain(onHomeScreen() && hereWords() !== "this device") : setup.LOST);
  }
  $("repair-btn").classList.toggle("ghost", !lost || !!state.lost.again); // the main button when it is the way on
  $("report-row").hidden = !(lost || alertsNow === "blocked" || alertsNow === "stuck" || (alertsNow === "off" && !!alertError));
  const others = alertsNow === "on" || checking ? push.otherKeyPcs(state.pcs) : [];
  if (alertsNow === "on" || checking) {
    const none = state.pcs.filter((p) => !p.vapid);
    if (none.length) lines.push(noKeyText(none));
    if (others.length) lines.push(setup.keyWarning(others.map(pcName))); // the last line: its Why? is right under it
  }
  $("push-why").hidden = !others.length;
  setText($("push-why").querySelector("p"), keyWhyText(others));
  $("push-key").textContent = lines.join("\n");
  $("push-key").hidden = !lines.length;
  drawFoot();
  drawArrived();
}

// "Last alert: 14:05.": from the worker's own note, else the newest alert kept (from before it made one).
async function drawArrived() {
  const last = $("push-last");
  last.hidden = alertsNow !== "on" && alertsNow !== "checking";
  if (last.hidden) return;
  if (!last.textContent) last.textContent = "\u00a0"; // (its line is there while the phone looks)
  const lost = alertsLost();
  await lastArrival();
  setText(last, arrivedAt ? `Last alert: ${whenText(arrivedAt, Date.now())}.` : "No alerts have arrived yet.");
  if (lost !== alertsLost()) renderAlertSettings();
}

async function lastArrival() {
  arrivedAt = Math.max(past(await store.lastArrived()), ...(await alerts.listAlerts()).map((a) => past(a.got)), past(arrivedAt));
}

// PCs that sent no alert key: "<PC> can't send alerts yet. Update <App> on it."
function noKeyText(pcs) {
  const by = new Map();
  for (const p of pcs) by.set(pcName(p), [...(by.get(pcName(p)) || []), APP_NAMES[p.app] || "the app"]);
  return [...by].map(([n, apps]) => `${n} can't send alerts yet. Update ${setup.nameList(apps)} on it.`).join(" ");
}

// "Hidden apps (N)" with Show again, while any app removed on this device is kept off it.
function renderHidden() {
  const n = state.hidden.length;
  $("hidden-apps").hidden = !n;
  $("hidden-count").textContent = `Hidden apps (${n})`;
  $("hidden-names").textContent = `${network.hiddenNames(state.hidden).join(", ")}.`;
}

const devsOpen = new Set(); // the PCs whose Devices are open: they stay open when an app adds itself meanwhile
function renderPcList() {
  const at = document.activeElement?.dataset.pcBtn;
  drawPcList();
  if (at) [...$("pc-list").querySelectorAll("[data-pc-btn]")].find((b) => b.dataset.pcBtn === at)?.focus({ preventScroll: true });
}

function drawPcList() {
  renderHidden();
  const box = $("pc-list");
  box.replaceChildren();
  if (!state.pcs.length) {
    box.append(el("div", "row muted", "No PCs paired yet."));
    return;
  }
  const other = new Set(push.otherKeyPcs(state.pcs).map((p) => p.key));
  // One heading per PC, then each app on it with its address and buttons.
  const sorted = [...state.pcs].sort((a, b) => pcName(a).localeCompare(pcName(b), "en", { numeric: true })
    || (machineOf(a) || "").localeCompare(machineOf(b) || "") || (a.app === "smu" ? -1 : 1));
  let lastPc = null;
  for (const pc of sorted) {
    const id = machineOf(pc) || pcName(pc);
    if (id !== lastPc) {
      lastPc = id;
      const head = el("div", "row pc-list-head");
      const icon = el("span", "pc-icon");
      icon.append(svg(PC_GLYPH));
      head.append(icon, el("span", "row-name", pcName(pc)));
      box.append(head);
    }
    const row = el("div", "row pc-row");
    const txt = el("div", "row-text");
    txt.append(appBadge(pc.app), addressText(pc.url));
    if (other.has(pc.key)) txt.append(el("span", "sub warn", "Can't send alerts here"));
    const actions = el("div", "row-actions");
    const devices = button(devsOpen.has(pc.key) ? "Hide" : "Manage", "btn small ghost", (e) => toggleDevices(pc, row, e.currentTarget));
    devices.dataset.pcBtn = `devices ${pc.key}`;
    devices.setAttribute("aria-expanded", "false");
    describedBy(devices, `pc-${pc.key}`, txt); // which app, on which PC
    actions.append(devices);
    row.append(txt, actions);
    box.append(row);
    if (devsOpen.has(pc.key)) toggleDevices(pc, row, devices);
  }
}

// What there is to manage about one app: the devices paired with it, and taking it off this one.
async function toggleDevices(pc, row, btn) {
  const next = row.nextElementSibling;
  if (next && next.classList.contains("devs")) {
    btn.setAttribute("aria-expanded", "false");
    btn.textContent = "Manage";
    devsOpen.delete(pc.key);
    return next.remove();
  }
  devsOpen.add(pc.key);
  btn.textContent = "Hide";
  btn.setAttribute("aria-expanded", "true");
  const part = el("div", "devs"), box = el("div");
  box.append(el("p", "muted", "Loading…"));
  const gone = button("Remove this app", "btn small danger", (e) => removePc(pc, e.currentTarget)); // there at once, and with the PC off
  gone.dataset.pcBtn = `remove ${pc.key}`;
  gone.setAttribute("aria-describedby", btn.getAttribute("aria-describedby"));
  const end = el("div", "devs-end");
  end.append(gone);
  part.append(box, end);
  row.after(part);
  try {
    const r = await pcApi.devices(pc);
    box.replaceChildren();
    for (const d of (Array.isArray(r.devices) ? r.devices : []).filter((x) => x && typeof x === "object")) {
      const line = el("div", "row");
      const name = typeof d.name === "string" ? d.name.slice(0, 40) : "Device";
      const icon = el("span", "pc-icon"); // the same box as the PC's own icon, so the lines under it line up
      icon.append(svg(PHONE_GLYPH));
      const label = el("span", null, d.me ? `${name} (this one)` : name);
      label.append(el("span", "sub", d.push ? "Gets alerts" : "No alerts"));
      line.append(icon, label);
      if (!d.me) {
        const remove = button("Remove", "btn small danger", async (e) => {
          const b = e.currentTarget;
          if (!(await ask({ title: `Remove ${name}?`, text: `It stops getting status and alerts from ${d.phone ? "all your PCs" : pcName(pc)}.`, yes: "Remove", danger: true }))) return;
          await busy(b, "Removing…", async () => {
            try {
              await pcApi.removeDevice(pc, String(d.id)).catch((err) => {
                if (err.status !== 404) throw err; // (it was removed already)
              });
              line.remove();
            } catch {
              tell(`Couldn't remove ${name}`, `Check that ${pcName(pc)} is reachable, then try again.`);
            }
          });
        });
        describedBy(remove, `dev-${pc.key}-${d.id}`, label);
        line.append(remove);
      }
      box.append(line);
    }
    if (!box.children.length) box.append(el("p", "muted", "No devices."));
  } catch (e) {
    // A refused token is a PC that answers: "can't reach" would send the person to Tailscale for nothing.
    box.replaceChildren(el("p", "muted", e && e.kind === "token"
      ? `${pcName(pc)} no longer knows this device. Remove this app, then pair it again.`
      : `Can't reach ${pcName(pc)} right now. ${setup.reachHint(reachWhy.get(pc.key), { device: pcName(pc), app: pc.app, here: hereWords() })}`));
  }
}

async function removePc(pc, btn) {
  const name = pcName(pc);
  if (!(await ask({ title: `Remove ${APP_NAMES[pc.app]} on ${name}?`, text: "This device stops showing it and getting its alerts. It stays away until you tap Show again under Hidden apps in Settings, or pair it again.", yes: "Remove", danger: true }))) return;
  let fault = null;
  // Gone from here first, also when the app is closed the next moment. Hidden too: the other apps on the owner's PCs don't
  // add it back by itself (Settings, Show again), nor does a sync that is out right now. Until the app there has heard it,
  // it goes on sending alerts: the removal is owed, and sent when it answers (network.tellHidden).
  const k = network.appKey(pc.app, pc.url), last = state.pcs.find((p) => p.key === pc.key) || pc;
  const owed = { token: last.token, ...(last.oldToken ? { old: last.oldToken } : {}), pc: last.pc || "" };
  state = { ...store.removePc(state, pc.key), hidden: network.hide(state.hidden, pc.app, pc.url), hiddenTold: { ...state.hiddenTold, [k]: owed } };
  forgetRemoved();
  persist();
  await busy(btn, "Removing…", async () => {
    const speaks = api.hello(last.url).catch(() => null);
    const kept = await alerts.listAlerts();
    const settle = async (hello) => keepTold(k, await network.toldNow(hello, last.app, owed.pc, async (app, id) => kept.find((a) => a.app === app && a.pc === id)?.id));
    try {
      await network.removeHere({ url: last.url, token: owed.token, old: owed.old, remove: (url, token) => api.removeDevice({ url, token }, "me") });
    } catch (e) {
      if (e.kind !== "token") return void (fault = e);
      if (state.hiddenTold[k]?.token === owed.token) keepTold(k, null); // that app doesn't know this device any more
      return;
    }
    if (state.hiddenTold[k]?.token !== owed.token) return; // a sync told it meanwhile
    await settle({ network: 2 }); // (at once: a sync now must not tell it again)
    const hello = await speaks;
    if (state.hiddenTold[k] && !state.hiddenTold[k].token) await settle(hello);
  });
  persistLast();
  renderPcList();
  badge();
  refreshAlerts();
  if (fault) {
    tell(fault.kind === "offline" ? `${name} couldn't be reached` : `${APP_NAMES[pc.app]} on ${name} had a problem`,
      `${APP_NAMES[pc.app]} on it is gone from this device. Its alerts stop once ${fault.kind === "offline" ? "that PC answers again" : "it works again"} while Let Me Know is open.`);
  }
}

// This device's name, told to one PC. A PC that doesn't answer now is told when it next does (fetchPc).
async function sendName(pc) {
  let owed = false;
  try {
    await pcApi.setMe(pc, { name: state.deviceName });
  } catch (e) {
    owed = e.kind === "offline";
  }
  const cur = state.pcs.find((p) => p.key === pc.key);
  if (!cur || !!cur.nameOwed === owed) return;
  state = store.updatePc(state, pc.key, { nameOwed: owed });
  persist();
}

function openSettings(push = true, back = false) {
  $("device-name").value = state.deviceName;
  devsOpen.clear();
  $("test-msg").hidden = $("hidden-msg").hidden = true;
  $("about").textContent = `Let Me Know ${VERSION}`;
  renderPcList();
  refreshAlerts();
  applyTheme();
  show("settings", back);
  if (push) remember("settings");
}

function setupSettings() {
  setLinks($("settings"));
  $("open-settings").addEventListener("click", () => openSettings());
  $("open-add").addEventListener("click", openAdd);
  $("open-alerts").addEventListener("click", () => openAlertList());
  $("push-btn").addEventListener("click", (e) => turnOnAlerts(e.currentTarget));
  $("show-whatsnew").addEventListener("click", () => {
    const w = whatsNew.again(VERSION);
    if (w) showWhatsNew(w, true);
  });
  $("unhide-btn").addEventListener("click", (e) => busy(e.currentTarget, "Looking…", async () => {
    $("hidden-msg").hidden = true;
    const left = await showAgain();
    $("hidden-msg").textContent = left;
    $("hidden-msg").hidden = !left;
  }));
  $("test-btn").addEventListener("click", () => holding(sendTest()));
  $("repair-btn").addEventListener("click", repairAlerts);
  $("device-name").addEventListener("keydown", (e) => {
    if (e.key === "Enter") e.target.blur(); // the keyboard's Done: it goes away, and the name is kept
  });
  $("device-name").addEventListener("change", async (e) => {
    const name = e.target.value.trim().slice(0, 40);
    if (!name) {
      e.target.value = state.deviceName;
      return;
    }
    state = { ...state, deviceName: name };
    persist();
    await Promise.all(state.pcs.map(sendName));
  });
  for (const b of document.querySelectorAll("[data-theme-pick]")) {
    b.addEventListener("click", () => {
      state = { ...state, theme: b.dataset.themePick };
      persist();
      applyTheme();
    });
  }
}

// ---------- Report a problem (lib/report.mjs) ----------

// Where the app says that something doesn't work: about "alerts", "reach" or "pair". Clicks: setupReport.
// key: the app it stands under, which the report then speaks of.
function reportButton(about, key = "") {
  const b = el("button", "btn small ghost fit", "Report a problem");
  b.type = "button";
  b.dataset.report = about;
  if (key) b.dataset.reportKey = key;
  return b;
}

let reportAbout = "", reportKey = "";
let reportNow = null; // the report on the page: { id, text }
let reportSent = false; // it went somewhere: the next one starts with an empty box
const versions = new Map(); // pc key -> the version its app gave (/v1/hello)

// push false: back or forward landed here, and the page is as it was left.
function openReport(about = "", push = true, key = "") {
  if (push) {
    reportAbout = about;
    reportKey = key;
    reportStep(false);
  }
  // Asked while the person types: what a PC says by then is in the report, and nothing waits for one that is off.
  for (const p of state.pcs) api.hello(p.url).then((r) => versions.set(p.key, String((r && r.version) || "")), () => {});
  lastArrival().catch(() => {});
  show("report", !push);
  if (push) remember("report");
}

function reportStep(ready) {
  $("report-form").hidden = ready;
  $("report-ready").hidden = !ready;
  reportSays("");
}

function reportSays(text, ok = true) {
  const m = $("report-msg");
  m.textContent = text;
  m.classList.toggle("ok", ok);
  m.classList.toggle("warn", !ok);
  m.hidden = !text;
}

function reportFacts() {
  const machines = [...new Set(state.pcs.map((p) => machineOf(p) || pcName(p)))];
  return {
    version: VERSION, ua: navigator.userAgent, touchPoints: navigator.maxTouchPoints || 0, homeScreen: onHomeScreen(), online: navigator.onLine !== false,
    permission: permission(), about: reportAbout, alerts: alertsNow === "nopc" && state.pcs.length ? "checking" : alertsNow, failed: !!alertError && !["stuck", "network"].includes(alertError), again: turnOnAgain(),
    lost: alertsNow === "on" && alertsLost() ? state.lost.at : 0, lostAgain: !!(state.lost && state.lost.again), otherKeys: alertsNow === "on" ? push.otherKeyPcs(state.pcs).length : 0,
    lastAlert: past(arrivedAt), pairing: pairFault, atPc: state.pcs.findIndex((p) => p.key === reportKey),
    pcs: state.pcs.map((p) => {
      const l = live.get(p.key) || {};
      return { app: p.app, machine: machines.indexOf(machineOf(p) || pcName(p)) + 1, version: versions.get(p.key) || "", why: reachWhy.get(p.key) || "", seen: l.okAt || 0,
        state: ["offline", "token"].includes(l.error) ? l.error : l.error ? "error" : l.fresh ? "ok" : "" };
    }),
  };
}

// The names this app knows, which come out of what the person typed.
function knownNames() {
  const out = [state.deviceName];
  const names = (v) => {
    for (const [k, x] of Object.entries(v && typeof v === "object" ? v : {})) {
      if (typeof x === "string" && /^(name|label|profile|event|person)$/i.test(k)) out.push(x);
      else names(x);
    }
  };
  for (const p of state.pcs) out.push(pcName(p), p.name, p.url.replace(/^https?:\/\//, "").split(/[.:]/)[0]);
  for (const l of live.values()) names(l.status);
  return out;
}

function makeReport() {
  const now = Date.now(), id = report.reportId();
  reportNow = { id, text: report.reportText({ id, said: report.mask($("report-said").value.slice(0, report.MAX_SAID), knownNames()), facts: reportFacts(), now }) };
  reportSent = false;
  $("report-text").textContent = reportNow.text;
  $("report-mail").href = report.mailLink(id, reportNow.text, navigator.userAgent).href;
  $("report-share").hidden = !navigator.share;
  $("report-mail").classList.toggle("ghost", !!navigator.share); // one main button
  reportStep(true);
  scrollTo(0, 0);
  $("report-ready-title").focus({ preventScroll: true });
}

async function copyReport(done) {
  try {
    await navigator.clipboard.writeText(reportNow.text);
    reportSent = true;
    reportSays(done);
  } catch {
    reportSays("Copying didn't work. Hold the text, choose Select all, then Copy.", false);
  }
}

function setupReport() {
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-report]");
    if (b) openReport(b.dataset.report, true, b.dataset.reportKey);
  });
  $("report-make").addEventListener("click", makeReport);
  $("report-share").addEventListener("click", async () => {
    reportSays("");
    try {
      await navigator.share({ title: `Let Me Know problem ${reportNow.id}`, text: reportNow.text });
      reportSent = true;
    } catch (e) {
      if (!e || e.name !== "AbortError") reportSays("Sharing didn't work. Use Write an email or Copy.", false); // (AbortError: closed again)
    }
  });
  $("report-mail").addEventListener("click", () => {
    reportSent = true;
    if (!report.mailLink(reportNow.id, reportNow.text, navigator.userAgent).whole) copyReport("Copied. Paste the text into the email yourself.");
  });
  $("report-copy").addEventListener("click", () => copyReport(`Copied. Paste it into an email to ${report.MAIL}.`));
  $("report-again").addEventListener("click", () => {
    if (reportSent) $("report-said").value = "";
    reportStep(false);
    $("report-said").focus({ preventScroll: true });
  });
}

// ---------- Service worker, updates ----------

// Draws where an update is (lib/updating.mjs): the bar at the bottom, or the card.
function drawUpdate({ phase, text, fraction }) {
  const T = updatingCard.TEXT;
  const bar = phase === "offer" || phase === "elsewhere";
  $("update").hidden = !bar;
  if (bar) {
    $("update-text").textContent = text;
    $("update-btn").textContent = phase === "offer" ? T.offerButton : T.elsewhereButton;
  }
  const card = $("updating"), failed = phase === "failed";
  card.dataset.phase = phase;
  if (phase !== "updating" && !failed) return closeDialog(card);
  $("updating-title").textContent = failed ? T.failedHeading : T.heading;
  setText($("updating-status"), text);
  // Read out: only what someone who waits needs to know, not every file and step (its title and foot are read as it opens).
  setText($("updating-said"), failed ? `${T.failedHeading}. ${text}` : text === T.slow ? text : "");
  $("updating-bar").hidden = failed;
  $("updating-bar").setAttribute("aria-valuenow", String(Math.round(fraction * 4) * 25)); // (in quarters: some screen readers say or sound every change)
  $("updating-bar").firstElementChild.style.transform = `scaleX(${fraction})`;
  $("updating-foot").hidden = failed;
  $("updating-actions").hidden = !failed;
  openDialog(card);
  if (failed) $("updating-retry").focus();
}

function pressUpdate() {
  updater?.press();
  fetch("sw.js", { cache: "no-store" })
    .then((r) => (r.ok ? r.text() : ""))
    .then((t) => {
      const line = updatingCard.versionLine(updatingCard.versionFromScript(t), VERSION);
      $("updating-version").textContent = line;
      $("updating-version").hidden = !line;
    })
    .catch(() => {});
}

// A new version is taken without a tap only when a reload can lose nothing: the list is on the screen, no dialog is up,
// nothing is typed, sent, paired or answered, and nobody is touching it. Never twice in a row.
const TOUCH_MS = 5000; // a page in sight waits this long after a touch or a key
const RELOAD_GAP_MS = 60_000;
const RELOADED = "lmk.reloaded"; // sessionStorage: when the app last reloaded itself for an update
let touchedAt = 0;
let reloadedAt = 0;
function mayTakeUpdate() {
  if (!document.hidden && (pressing || Date.now() - touchedAt < TOUCH_MS)) return false;
  // (unsaved: what this device couldn't keep, a new pairing among it, lives in this page alone)
  if ($("home").hidden || pendingOpen || lookingForTap || working || unsaved || api.writing()) return false;
  if ([...sent.values()].some((s) => s.state === "sending")) return false;
  if ([...document.querySelectorAll("dialog")].some((d) => d.open || d.hasAttribute("open"))) return false;
  if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return false;
  // (this device's name is always filled in: it counts only while it has the cursor)
  const boxes = [...document.querySelectorAll("input"), ...document.querySelectorAll("textarea")];
  if (boxes.some((b) => b.id !== "device-name" && (b.value || "").trim())) return false;
  let at = reloadedAt;
  try {
    at = Number(sessionStorage.getItem(RELOADED)) || at;
  } catch {
    // no storage: a reload starts the count anew
  }
  return !(at && Math.abs(Date.now() - at) < RELOAD_GAP_MS);
}

const LEFT_AT = "lmk.place"; // sessionStorage: where the list was left, over a reload for an update
function reloadForUpdate() {
  reloadedAt = Date.now();
  try {
    sessionStorage.setItem(RELOADED, String(reloadedAt));
    if (!$("home").hidden) sessionStorage.setItem(LEFT_AT, JSON.stringify({ y: scrollY, why: [...whyOpen] }));
  } catch {
    // no storage
  }
  location.reload();
}

// After such a reload the list is as it was left: scrolled as far, the same "Why?" lines open. Once.
let leftAt = 0; // how far it was scrolled, until what is drawn above the list is there again
function toPlace() {
  if (leftAt && !touchedAt && !$("home").hidden) scrollTo(0, leftAt);
}

function takePlace() {
  try {
    const place = JSON.parse(sessionStorage.getItem(LEFT_AT) || "null");
    sessionStorage.removeItem(LEFT_AT);
    for (const key of place?.why || []) whyOpen.add(key);
    return Number(place?.y) || 0;
  } catch {
    return 0;
  }
}

function watchUpdates(reg) {
  updater?.stop();
  updater = updatingCard.createUpdater({
    reg, container: navigator.serviceWorker, show: drawUpdate, reload: reloadForUpdate, idle: mayTakeUpdate,
  });
}

function setupUpdates() {
  $("update-btn").addEventListener("click", pressUpdate);
  $("updating-retry").addEventListener("click", pressUpdate);
  $("updating-close").addEventListener("click", () => updater?.close());
  const card = $("updating");
  card.addEventListener("cancel", (e) => {
    e.preventDefault(); // Esc closes only a failed update
    updater?.close();
  });
  card.addEventListener("close", () => {
    if (card.dataset.phase === "updating") openDialog(card); // some browsers close it on a second Esc all the same
  });
}

// The "What's new" card: once per version, on the first open after an update (the page behind stays usable), and from
// Settings. A first open only remembers the version.
let newsModal = false; // opened from Settings, over the page
function showWhatsNew({ version, groups, more }, modal) {
  newsModal = modal;
  $("whatsnew-version").textContent = `Version ${version}`;
  $("whatsnew-list").replaceChildren(...groups.flatMap((g) => {
    const ul = el("ul");
    ul.append(...g.points.map((p) => el("li", null, p)));
    return [group(g.title), ul];
  }));
  const text = whatsNew.moreText(more);
  $("whatsnew-more").textContent = text;
  $("whatsnew-more").hidden = !text;
  openDialog($("whatsnew"), modal);
  $("whatsnew-ok").focus({ preventScroll: true });
}

let newsDue = null; // whatsNew.plan's answer, until it has been shown: an app opened from an alert shows the alert first
function setupWhatsNew() {
  try {
    newsDue = whatsNew.plan(localStorage.getItem(whatsNew.KEY) || "", VERSION);
  } catch {
    return; // no storage: never show, never repeat
  }
  if (!newsDue.show || (!pendingOpen && !$("home").hidden)) showNews();
}

function showNews() {
  const p = newsDue;
  newsDue = null;
  try {
    if (p.store) localStorage.setItem(whatsNew.KEY, p.store);
  } catch {
    return;
  }
  if (p.show) showWhatsNew(p.show, false);
}

// The worker, set up on opening, and again when its first install didn't go through (a file that didn't load): the
// browser forgets such a worker altogether, and without one there are no alerts and no opening offline.
let registering = null;
function checkWorker() {
  if (!("serviceWorker" in navigator) || registering) return;
  if (swReg && (swReg.installing || swReg.waiting || swReg.active)) return;
  registering = swReady = navigator.serviceWorker.register("sw.js", { scope: "./", updateViaCache: "none" }).then((reg) => {
    if (reg !== swReg) watchUpdates(reg);
    swReg = reg;
    reg.update().catch(() => {});
    return reg;
  }, () => null).finally(() => {
    registering = null;
  });
}

function setupWorker() {
  if (!("serviceWorker" in navigator)) return;
  setupUpdates();
  for (const type of ["pointerdown", "pointerup", "keydown", "wheel", "touchmove"]) {
    addEventListener(type, () => (touchedAt = Date.now()), { capture: true, passive: true });
  }
  // Listened to before the worker is asked for: an alert tapped while the app was still loading has its message waiting.
  // From the worker: an alert was tapped (open that PC/task), one arrived (refresh now), or a new version is on its way.
  navigator.serviceWorker.addEventListener("message", (e) => {
    const d = e.data || {};
    if ((d.type === "open" || d.type === "open-again") && typeof d.pc === "string") {
      openTapped(d);
    } else if (d.type === "refresh") {
      if (Number(d.at)) noteArrival(Number(d.at));
      if (d.kind === "test") testCame?.(d);
      needsKept = ""; // the worker has counted this one: the app's own count goes over it
      readAlerts();
      if (state.pcs.length) refresh(true);
    } else if (d.type === "address") {
      syncAlerts({ again: true }); // the browser changed this device's push address
    } else if (d.type === "progress") updater?.progress(Number(d.done), Number(d.total));
  });
  checkWorker();
  setInterval(lookForUpdate, 30 * 60 * 1000);
}

// An alert was tapped: its page, or the task with the answer that was picked. Once for each tap.
const TAP_MS = 60_000; // a kept tap older than this is forgotten: it must not pull somebody back later
const tapsTaken = new Set();
let lookingForTap = 0;
function openTapped(d) {
  if (d.tap) {
    if (tapsTaken.has(d.tap)) return;
    tapsTaken.add(d.tap);
  }
  const reply = answerFromParams(new URLSearchParams({ q: String(d.question || ""), answer: String(d.answer || "") }));
  endAsk(false); // a card that is open was about something else
  closeDialog($("whatsnew"));
  const want = wantOpen({ pc: d.pc, app: String(d.app || ""), task: String(d.task || ""), reply, alert: typeof d.alert === "string" ? d.alert : "" });
  if (!(want.alert && !reply) && $("home").hidden && !detailOf) listInstead();
  pendingOpen = want;
  tryOpen();
  refresh(true);
  if (d.tap) store.dropTap(d.tap);
}

// A tap whose message never reached a page (it came while this one was reloading): the worker kept it.
async function takeKeptTap() {
  lookingForTap++;
  try {
    const d = await store.keptTap();
    if (!d?.tap || typeof d.pc !== "string") return;
    const age = Date.now() - d.at;
    if (age >= 0 && age < TAP_MS) openTapped(d);
    else store.dropTap(d.tap);
  } finally {
    lookingForTap--;
  }
}

function lookForUpdate() {
  checkWorker();
  swReg?.update().catch(() => {});
}

// The app is looked at: just opened, or in front again.
function onOpen() {
  adoptSaved();
  for (const l of live.values()) l.offAt = 0; // a clock can have been set while nobody looked
  readAlerts(); // the worker's word of one that came meanwhile can get lost
  takeKeptTap(); // and so can the word of one that was tapped
  render(); // answers from before a long sleep are old now (isFresh)
  if (!$("add").hidden && !$("scan-step").hidden && !scanner) startCamera();
  if (state.pcs.length) startPolling();
  if (swReg) lookForUpdate();
  // Every open: permission may have changed in Settings, the subscription may have gone or moved, or a PC may have
  // dropped it. Subscribing here happens only where permission is already granted.
  syncAlerts({ check: true });
  netSync();
}

function init() {
  persist();
  // A reload starts on the list: forget a screen the page was on before it. The app puts the list's scroll back
  // itself (show), so the browser's own restoring on back must not undo it.
  try {
    history.scrollRestoration = "manual";
    if (history.state && history.state.lmk) history.replaceState(null, "", location.pathname + location.search);
  } catch {
    // no history here
  }
  applyTheme();
  wide.addEventListener("change", renderList);
  for (const m of wider) m.addEventListener("change", renderList);
  // The network went or came back: said at once, and the PCs are asked again without waiting for the next round.
  addEventListener("offline", renderList);
  addEventListener("online", () => {
    renderList();
    if (document.hidden || !state.pcs.length) return;
    refresh(true);
    netSync();
  });
  addEventListener("storage", (e) => {
    if (e.key === store.KEY) adoptSaved();
  });
  setupDoubleTap();
  setupList();
  setupDialogs();
  $("drops-clear").addEventListener("click", clearAllDrops);
  setupAdd();
  setupSettings();
  setupReport();
  setupPull();
  for (const b of document.querySelectorAll("[data-close]")) b.addEventListener("click", goBack);
  setupDetail();
  setupQuefix();
  setupAlerts();
  if (pendingOpen && pendingOpen.alert && !pendingOpen.reply) tryOpen(); // opened from an alert: its page at once
  document.addEventListener("click", (e) => {
    if (e.target.closest("#settings [data-add]")) openAdd();
  });
  try {
    navigator.storage?.persist?.();
  } catch {
    // best effort
  }
  leftAt = takePlace();
  render();
  toPlace();
  // With permission granted, whether alerts are on depends on the subscription: wait for syncAlerts rather than
  // flash a "Turn on alerts" step that goes away a moment later.
  if (!(supported === "ok" && permission() === "granted")) refreshAlerts(null, null);
  setInterval(tick, 1000);
  setInterval(() => {
    if (document.hidden) return;
    netSync();
    syncAlerts({ check: true }); // an app left open for hours: the push address may have changed, or a PC dropped it
  }, network.SYNC_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      hides++;
      stopPolling();
      needsKept = "";
      badge(); // what the person has seen as the app goes out of sight, for the number while it is closed
      stopScan(); // the camera never stays on behind another app; it starts again with the page (onOpen)
      fingerOn = ""; // a screen locked under a finger may never say that it was lifted
      pressing = false;
      updater?.take();
    } else {
      touchedAt = 0;
      updater?.take(); // before anything else is started
      onOpen();
    }
  });
  setupWorker();
  setupWhatsNew();
  if (!document.hidden) onOpen(); // a page that opens (or reloads itself) in the background waits until it is looked at
}

init();
document.documentElement.dataset.up = "1"; // the app came up (rescue.js)
