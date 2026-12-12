// node --test letmeknow/tests
// AnyPhone as a third app next to SMU and TabGod: its name, its port, its pairing code, its status and its alerts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import * as S from "../lib/status.mjs";
import * as store from "../lib/store.mjs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const NOW = Date.parse("2026-11-01T00:00:00+00:00");

test("anyphone: a known app with its own name", () => {
  assert.equal(S.APP_NAMES.anyphone, "AnyPhone");
  assert.equal(S.normalizeStatus({ app: "anyphone" }).app, "anyphone");
  assert.equal(S.normalizeStatus({ app: "AnyPhone" }).app, null, "the name is matched exactly, lower case");
  assert.equal(S.normalizeStatus({ app: "anyphone", tasks: [], quefix: { live: true, rows: [] } }).quefix, null, "QueFix is TabGod's alone");
});

test("anyphone: told apart by its port when the PC does not say which app it is", () => {
  assert.equal(S.appFromUrl("https://farm.tail1234.ts.net:8444"), "anyphone");
  assert.equal(S.appFromUrl("https://farm.tail1234.ts.net:8444/"), "anyphone");
  assert.equal(S.appFromUrl("https://farm.tail1234.ts.net:8443"), "tabgod");
  assert.equal(S.appFromUrl("https://farm.tail1234.ts.net"), "smu");
  assert.equal(S.appFromUrl("https://farm.tail1234.ts.net:443"), "smu");
  assert.equal(S.appFromUrl("https://farm.tail1234.ts.net:18444"), "smu", "only the whole port counts");
  for (const odd of ["", null, undefined, 8444, {}]) assert.equal(S.appFromUrl(odd), "smu");
});

test("anyphone: its QR code pairs, with the port kept in the address", () => {
  const qr = JSON.stringify({ lmk: 1, app: "anyphone", url: "https://farm.tail1234.ts.net:8444", pc: "a1b2c3d4e5f60718", name: "Workshop PC", code: "K7Q2-9XMP" });
  const p = S.parsePairing(qr);
  assert.equal(p.app, "anyphone");
  assert.equal(p.url, "https://farm.tail1234.ts.net:8444");
  assert.equal(p.pc, "a1b2c3d4e5f60718");
  assert.equal(p.name, "Workshop PC");
  assert.equal(S.normalizeAddress("farm.tail1234.ts.net:8444"), "https://farm.tail1234.ts.net:8444");
  assert.equal(S.tailnetSuffix(p.url), "tail1234.ts.net");
  // One PC running SMU, TabGod and AnyPhone is three entries, never one replacing another.
  const keys = ["smu", "tabgod", "anyphone"].map((app) => store.pcKey(app, "a1b2c3d4e5f60718", "https://x"));
  assert.equal(new Set(keys).size, 3);
});

test("anyphone: a run shows its time left on the PC's card, after SMU and TabGod", () => {
  const status = (app, tasks) => S.normalizeStatus({ app, device: { name: "Workshop PC", id: "a1b2c3d4e5f60718", active: true }, tasks });
  const run = { id: "r1", name: "Send run", done: 12, failed: 1, left: 30, running: true, needs_you: false, needs_you_reason: null,
    per_person_seconds: 9, eta_seconds: 270, eta_at: new Date(NOW + 270_000).toISOString() };
  const s = status("anyphone", [run]);
  const [t] = s.tasks;
  assert.deepEqual([t.name, t.done, t.failed, t.left, t.running, t.learned, t.perPersonSeconds], ["Send run", 12, 1, 30, true, null, 9]);
  assert.equal(S.rowTime(t, NOW, NOW).left, "5 min", "no `learned` sent: the time shows, not SMU's 'learning the form'");
  const entry = (app, st) => ({ key: `${app}:a1b2c3d4e5f60718`, app, device: "Workshop PC", pcId: "a1b2c3d4e5f60718", fetchedAt: NOW, okAt: NOW, error: "", status: st });
  const groups = S.buildGroups([entry("anyphone", s), entry("tabgod", status("tabgod", [])), entry("smu", status("smu", []))], NOW);
  assert.equal(groups.length, 1, "one card for the PC");
  assert.deepEqual(groups[0].apps.map((a) => a.app), ["smu", "tabgod", "anyphone"]);
  assert.equal(groups[0].state, "running");
  assert.equal(groups[0].minSecs, 270);
  const rows = groups[0].apps[2].rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].app, "anyphone");
});

test("anyphone: a wait names AnyPhone, and the PC's own sentence wins", () => {
  const [t] = S.normalizeStatus({ app: "anyphone", tasks: [{ id: "r1", name: "Send run", needs_you: true, needs_you_reason: "Needs attention" }] }).tasks;
  assert.equal(S.whatToDo("anyphone", t, "Workshop PC"), "Open AnyPhone on Workshop PC to see what it needs.");
  assert.equal(S.whatToDo("anyphone", t, ""), "Open AnyPhone on the PC to see what it needs.");
  const [own] = S.normalizeStatus({ app: "anyphone", tasks: [{ id: "r1", name: "Send run", needs_you: true, needs_you_reason: "Needs attention",
    detail: { kind: "attention", what_to_do: "On Workshop PC, open AnyPhone and plug phone 4 back in." } }] }).tasks;
  assert.equal(S.whatToDo("anyphone", own, "Workshop PC"), "On Workshop PC, open AnyPhone and plug phone 4 back in.");
  assert.equal(S.whatToDo("tabgod", t, "Workshop PC"), "Open TabGod on Workshop PC, the window was left for you on that profile.");
  assert.equal(S.whatToDo("other", t, "Workshop PC"), "Open the app on Workshop PC to see what it needs.");
});

function loadWorker() {
  const handlers = {};
  const shown = [];
  const self = {
    location: new URL("https://dmftrading.co.uk/letmeknow/sw.js"),
    addEventListener: (type, fn) => {
      handlers[type] = fn;
    },
    registration: { showNotification: async (title, options) => shown.push({ title, options }) },
    clients: { matchAll: async () => [], openWindow: async () => {}, claim: async () => {} },
    skipWaiting: () => {},
  };
  vm.runInNewContext(read("../sw.js"), { self, URL, console, Date, Number });
  const fire = async (payload) => {
    const waits = [];
    handlers.push({ data: { json: () => payload }, waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  };
  return { shown, fire };
}

test("anyphone: its alerts are tagged and opened as AnyPhone's, not as another app's", async () => {
  const w = loadWorker();
  const base = { v: 1, app: "anyphone", pc: "a1b2c3d4e5f60718", pc_name: "Workshop PC", task: "r1", task_name: "Receive run", at: "2026-11-01T00:12:31+00:00" };
  await w.fire({ ...base, kind: "finished", title: "Workshop PC finished", body: "Receive run: done - 40 done, 2 failed" });
  await w.fire({ ...base, kind: "finished" });
  const [own, words] = w.shown;
  assert.equal(own.title, "Workshop PC finished");
  assert.equal(own.options.body, "Receive run: done - 40 done, 2 failed");
  assert.equal(own.options.tag, "anyphone-a1b2c3d4e5f60718-r1");
  const { alert, ...ownData } = own.options.data;
  assert.ok(alert);
  assert.deepEqual(ownData, { app: "anyphone", pc: "a1b2c3d4e5f60718", task: "r1", kind: "finished" });
  assert.equal(words.title, "Workshop PC finished");
  assert.equal(words.options.body, "Receive run: done");
});

test("anyphone: the badge, its colours and the words on the page are there", () => {
  const app = read("../app.js");
  const css = read("../app.css");
  assert.match(app, /anyphone: \["M11 4h5/, "the badge glyph");
  assert.match(css, /\.app-anyphone \{ background: var\(--ap-soft\); color: var\(--ap\); \}/);
  assert.equal((css.match(/--ap: #/g) || []).length, 2, "a colour for the dark and the light theme");
  assert.equal((css.match(/--ap-soft: rgba/g) || []).length, 2);
  for (const file of ["../index.html", "../manifest.webmanifest", "../app.js"]) {
    assert.ok(!/SMU (or|and) TabGod\b(?!,)/.test(read(file).replace(/^\s*\/\/.*$/gm, "")), `${file} still names only SMU and TabGod`);
  }
  assert.ok(!/:8443\$/.test(app), "the app asks appFromUrl, not a port test of its own");
  assert.match(read("../sw.js"), /anyphone: "AnyPhone"/);
});
