// The alert history: what the worker keeps for each push, where a tap goes, and the words of an alert's page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import * as alerts from "../lib/alerts.mjs";
import * as nav from "../lib/nav.mjs";

function loadWorker({ windows = [] } = {}) {
  const handlers = {};
  const shown = [];
  const opened = [];
  const ctx = {
    self: {
      location: new URL("https://dmftrading.co.uk/letmeknow/sw.js"),
      addEventListener: (type, fn) => (handlers[type] = fn),
      registration: { showNotification: async (title, options) => shown.push({ title, options }) },
      clients: { matchAll: async () => windows, openWindow: async (url) => opened.push(url), claim: async () => {} },
      skipWaiting: () => {},
    },
    URL, console, Date, Number, Math,
  };
  vm.runInNewContext(readFileSync(new URL("../sw.js", import.meta.url), "utf8"), ctx);
  const fire = async (type, event) => {
    const waits = [];
    handlers[type]({ ...event, waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  };
  return { ctx, shown, opened, fire };
}

const plain = (x) => JSON.parse(JSON.stringify(x));
const base = { v: 1, app: "anyphone", pc: "a1b2c3d4e5f60718", pc_name: "Workshop PC", task: "r1", task_name: "Receive run",
  at: "2026-12-12T23:00:00Z" };

test("record: everything the push said, checked once, for the alert's page", () => {
  const { ctx } = loadWorker();
  const p = { ...base, kind: "failed", title: "Workshop PC: a run stopped", body: "Receive run: stopped - no SIM",
    todo: "Put a SIM in phone 4, then press Start.", url: "https://farm.tail1234.ts.net:8444/#/runs/r1" };
  const n = ctx.notice(p);
  const r = plain(ctx.record(p, n, "abc123", 1000));
  assert.deepEqual(r, {
    id: "abc123", got: 1000, at: Date.parse(base.at), app: "anyphone", pc: base.pc, pcName: "Workshop PC", task: "r1",
    taskName: "Receive run", kind: "failed", reason: "", title: "Workshop PC: a run stopped",
    body: "Receive run: stopped - no SIM", todo: "Put a SIM in phone 4, then press Start.",
    url: "https://farm.tail1234.ts.net:8444/#/runs/r1", question: "", answers: [], read: false,
  });
});

test("record: only http(s) links are kept, and the sender's id is used when it is a sound one", () => {
  const { ctx } = loadWorker();
  for (const url of ["javascript:alert(1)", "data:text/html,x", "not a url", 42, "https://x/" + "a".repeat(600)]) {
    const p = { ...base, kind: "finished", url };
    assert.equal(ctx.record(p, ctx.notice(p), "i", 0).url, "", String(url).slice(0, 20));
  }
  assert.equal(ctx.alertId({ id: "lmk_0123456789abcdef" }), "lmk_0123456789abcdef");
  assert.match(ctx.alertId({ id: "bad id!" }), /^[0-9a-z]+-[0-9a-z]+$/);
  assert.match(ctx.alertId({}), /^[0-9a-z]+-[0-9a-z]+$/);
});

test("worker: each alert carries its id, and a tap opens that alert's page", async () => {
  const w = loadWorker();
  await w.fire("push", { data: { json: () => ({ ...base, id: "a_00000001", kind: "finished" }) } });
  const n = w.shown[0];
  assert.equal(n.options.data.alert, "a_00000001");
  await w.fire("notificationclick", { notification: { close() {}, data: n.options.data } });
  assert.deepEqual(w.opened, [`https://dmftrading.co.uk/letmeknow/?alert=a_00000001&pc=${base.pc}&app=anyphone&task=r1`]);
});

test("worker: an alert with no PC still opens its page; an open window is told which alert", async () => {
  const none = loadWorker();
  await none.fire("notificationclick", { notification: { close() {}, data: { alert: "a_00000002", kind: "test" } } });
  assert.deepEqual(none.opened, ["https://dmftrading.co.uk/letmeknow/?alert=a_00000002"]);
  const posted = [];
  const win = { focus: async () => {}, postMessage: (m) => posted.push(plain(m)) };
  const open = loadWorker({ windows: [win] });
  await open.fire("notificationclick", { notification: { close() {}, data: { alert: "a_00000003", app: "smu", pc: base.pc, task: "t1" } } });
  assert.deepEqual(posted, [{ type: "open", pc: base.pc, app: "smu", task: "t1", alert: "a_00000003" }]);
});

test("words: what to do for every kind, the sender's own words first", () => {
  const r = { app: "anyphone", pcName: "Workshop PC", kind: "", reason: "", question: "", todo: "" };
  assert.equal(alerts.todoText({ ...r, todo: "Do this." }), "Do this.");
  assert.match(alerts.todoText({ ...r, kind: "needs_you" }), /Open AnyPhone on Workshop PC/);
  assert.match(alerts.todoText({ ...r, kind: "needs_you", question: "q_1234" }), /^Answer below/);
  assert.match(alerts.todoText({ ...r, kind: "finished" }), /^Nothing to do/);
  assert.match(alerts.todoText({ ...r, kind: "failed" }), /stopped on an error/);
  assert.match(alerts.todoText({ ...r, kind: "stopped", reason: "quiet" }), /Check that Workshop PC is on/);
  assert.match(alerts.todoText({ ...r, kind: "stopped" }), /stopped on its own/);
  assert.match(alerts.todoText({ ...r, kind: "test" }), /alerts work/);
  assert.match(alerts.todoText({ ...r, kind: "queue" }), /QueFix/);
  assert.equal(alerts.kindLabel({ kind: "stopped", reason: "quiet" }), "Went quiet");
  assert.equal(alerts.kindTone({ kind: "needs_you" }), "red");
  assert.equal(alerts.sourceText({ app: "smu", pcName: "Office PC" }), "SMU on Office PC");
  assert.equal(alerts.sourceText({}), "Let Me Know");
});

test("nav: an alert's page and the list of alerts are history entries", () => {
  assert.deepEqual(nav.entryFor("alert", { id: "a1" }), { lmk: "alert", id: "a1" });
  assert.deepEqual(nav.entryFor("alerts"), { lmk: "alerts" });
  assert.deepEqual(nav.screenFor({ lmk: "alert", id: "a1" }, []), { screen: "alert", id: "a1" });
  assert.deepEqual(nav.screenFor({ lmk: "alert", id: "" }, []), { screen: "home" });
  assert.deepEqual(nav.screenFor({ lmk: "alerts" }, []), { screen: "alerts" });
  assert.equal(nav.sameEntry({ lmk: "alert", id: "a1" }, { lmk: "alert", id: "a1" }), true);
  assert.equal(nav.sameEntry({ lmk: "alert", id: "a1" }, { lmk: "alert", id: "a2" }), false);
});

test("the page has the alert screens and the worker keeps the new module offline", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  for (const id of ["open-alerts", "alerts-unread", "alerts-body", "alert-body", "alert-title"]) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(readFileSync(new URL("../sw.js", import.meta.url), "utf8"), /"lib\/alerts\.mjs"/);
});
