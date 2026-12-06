// Every screen and state of the app, each one made the same way every time: the mock's PCs reset, the wanted ones
// paired straight through their API (no tapping), the phone's saved list written, the app opened, then the steps that
// bring that state up. Used by controls.mjs (what every control does) and shots.mjs (how every screen looks).
// Needs dev/mock_pc.py running (site on 8765, PCs 8791 to 8802).
import { ORIGIN, SITE, sleep } from "./driver.mjs";

export const ALL = [8791, 8792, 8793, 8794, 8795, 8796, 8797, 8798, 8799, 8800, 8801]; // 11 apps on 8 PCs
export const KINDS = [8802]; // one SMU PC with every kind of wait
const DEVICE = "iPhone";
const OLD_KEY = Buffer.from([4, ...new Array(64).fill(7)]).toString("base64url"); // an alert key no mock PC uses
// Where this script reaches the mock; LMK_HOSTIP when the browser and the mock use another loopback address (see driver.mjs).
const HOST = process.env.LMK_HOSTIP || "localhost";
// PCs set up before a state starts were paired a day ago: past the app's setting-up time, as in everyday use.
const PAIRED_BEFORE = () => Date.now() - 86_400_000;

export const shown = (id) => `!document.getElementById(${JSON.stringify(id)}).hidden`;
const LIST_READY = `(() => { const s = document.getElementById("summary"); const l = document.getElementById("list");
  return !!l && (!!l.querySelector(".empty") || (s && /updated/.test(s.textContent))); })()`;
const DETAIL_SHOWN = `!document.getElementById("detail").hidden && !!document.querySelector("#detail-body .card")`;

export async function mock(port, path) {
  // A busy PC with thousands of sockets in TIME_WAIT can leave a connection hanging: each try is cut after 8 s.
  for (let i = 0; ; i++) {
    try {
      return await (await fetch(`http://${HOST}:${port}${path}`, { signal: AbortSignal.timeout(8000) })).json();
    } catch (e) {
      if (i >= 3) throw e;
    }
  }
}

// Pairs this test phone with a mock PC straight through its API and returns the entry the app keeps for it.
async function pairNode(port) {
  const { code } = await mock(port, "/dev/code");
  const r = await (await fetch(`http://${HOST}:${port}/v1/pair`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, device_name: DEVICE }) })).json();
  if (!r.token) throw new Error(`pairing with :${port} failed: ${JSON.stringify(r)}`);
  return { key: `${r.app}:${r.pc.id}`, app: r.app, url: `http://localhost:${port}`, pc: r.pc.id, name: r.pc.name, token: r.token,
    deviceId: r.device_id, vapid: r.vapid_public_key || "", pushEndpoint: "", pairedAt: PAIRED_BEFORE(), rotatedAt: Date.now() };
}

// A made-up paired PC at a port nothing listens on: it never answers anything.
export const deadPc = (port, app, pc, name) => ({ key: `${app}:${pc}`, app, url: `http://localhost:${port}`, pc, name,
  token: "dead", deviceId: "d_dead", vapid: "", pushEndpoint: "", pairedAt: PAIRED_BEFORE(), rotatedAt: Date.now() });

export function world(d, paired) {
  const w = { d, paired };
  w.click = async (sel, then = null) => {
    await d.waitFor(`!!document.querySelector(${JSON.stringify(sel)})`, 15000, sel);
    await d.evaluate(`document.querySelector(${JSON.stringify(sel)})?.click()`);
    if (then && !(await d.waitFor(then, 15000, then))) {
      await d.evaluate(`document.querySelector(${JSON.stringify(sel)})?.click()`); // the app may not have been listening yet
      await d.waitFor(then, 15000, `${then} (second click)`);
    }
  };
  w.openAdd = () => w.click("#open-add", shown("add"));
  w.showType = async () => { await w.openAdd(); await w.click("#show-type", shown("type-form")); };
  w.fill = (address, code) => d.evaluate(`document.getElementById("f-address").value = ${JSON.stringify(address)};
    document.getElementById("f-code").value = ${JSON.stringify(code)}; true`);
  w.typePair = async (address, code) => {
    await w.showType();
    await w.fill(address, code);
    await d.evaluate(`document.getElementById("type-form").requestSubmit()`);
    await d.waitFor(`!document.getElementById("add-msg").hidden || !document.getElementById("done-step").hidden`, 20000, "pair answer");
  };
  w.qr = async (port, patch = {}) => {
    const { qr } = await mock(port, "/dev/code");
    return JSON.stringify({ ...JSON.parse(qr), ...patch });
  };
  w.scan = async (port, patch) => {
    const qr = await w.qr(port, patch);
    await w.openAdd();
    await d.evaluate(`window.__qr = ${JSON.stringify(qr)}`);
    await d.waitFor(shown("confirm-step"), 20000, "confirm step");
  };
  const inCard = (device) => `[...document.querySelectorAll("#list .pc")].find((c) => c.querySelector(".pc-name").textContent === ${JSON.stringify(device)})`;
  w.row = (device, task) => `(() => { const c = ${inCard(device)}; return c && [...c.querySelectorAll("[data-row]")].find((r) => r.querySelector(".task-name").textContent === ${JSON.stringify(task)}); })()`;
  w.clickRow = async (device, task) => {
    if (!(await d.waitFor(`!!${w.row(device, task)}`, 20000, `row ${device} / ${task}`))) return;
    await d.evaluate(`${w.row(device, task)}.click()`);
    await d.waitFor(DETAIL_SHOWN, 8000, "detail shown");
  };
  w.clickQf = async (device) => {
    if (!(await d.waitFor(`!!${inCard(device)}?.querySelector(".quefix-row")`, 20000, `quefix ${device}`))) return;
    await d.evaluate(`${inCard(device)}.querySelector(".quefix-row").click()`);
    await d.waitFor(`!document.getElementById("detail").hidden && !!document.querySelector("#detail-body .qf-list, #detail-body .nothing")`, 8000, "quefix shown");
  };
  w.refreshNow = () => d.evaluate(`document.dispatchEvent(new Event("visibilitychange"))`);
  w.settings = () => w.click("#open-settings", shown("settings"));
  w.answerNode = async (port, taskQuestion, answer) => {
    const r = await fetch(`http://${HOST}:${port}/v1/answer`, { method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${paired[port].token}` },
      body: JSON.stringify({ question: taskQuestion, answer }) });
    return r.status;
  };
  return w;
}

// One state. size: the phone this is looked at on (shots.mjs runs every size); standalone: the Home Screen app;
// pushOn: the browser's alert subscription works; perm: the browser's notification permission.
const S = [];
function state(id, o = {}) {
  S.push({ id, size: "393", ports: [], extra: [], standalone: true, pushOn: true, perm: "granted", ready: LIST_READY, ...o });
}

// ----- first run and adding a PC
state("firstrun-home-screen", { pushOn: false, perm: "prompt" });
state("firstrun-safari-tab", { standalone: false, pushOn: false, perm: "prompt" });
state("firstrun-android", { size: "and393", standalone: false, pushOn: false, perm: "prompt" });
state("add-scan", { ports: [8791], steps: (w) => w.openAdd() });
state("add-scan-safari-tab", { ports: [8791], standalone: false, pushOn: false, perm: "prompt", steps: (w) => w.openAdd() });
state("add-scan-not-lmk", { ports: [8791], steps: async (w) => {
  await w.openAdd();
  await w.d.evaluate(`window.__qr = "hello world"`);
  await w.d.waitFor(`/isn.t a Let Me Know code/.test(document.getElementById("scan-note").textContent)`, 8000, "scan note");
} });
state("add-camera-off", { ports: [8791], noCamera: true, steps: async (w) => {
  await w.openAdd();
  await w.d.waitFor(shown("type-form"), 8000, "typed form");
} });
state("add-typed", { ports: [8791], steps: (w) => w.showType() });
state("add-typed-no-address", { ports: [8791], steps: async (w) => {
  await w.showType();
  await w.d.evaluate(`document.getElementById("type-form").requestSubmit()`);
  await w.d.waitFor(shown("add-msg"), 3000, "message");
} });
state("add-typed-no-code", { ports: [8791], steps: async (w) => {
  await w.showType();
  await w.fill("http://localhost:8793", "");
  await w.d.evaluate(`document.getElementById("type-form").requestSubmit()`);
  await w.d.waitFor(shown("add-msg"), 3000, "message");
} });
state("pair-wrong-code", { ports: [8791], steps: (w) => w.typePair("http://localhost:8793", "AAAA-BBBB") });
state("pair-too-many-tries", { ports: [8791], steps: async (w) => {
  for (let i = 0; i < 6; i++) {
    await fetch(`http://${HOST}:8793/v1/pair`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "ZZZZ-ZZZZ", device_name: "probe" }) });
  }
  const { code } = await mock(8793, "/dev/code");
  await w.typePair("http://localhost:8793", code);
} });
state("pair-device-list-full", { ports: [8791], steps: async (w) => {
  await mock(8795, "/dev/fill?n=10");
  const { code } = await mock(8795, "/dev/code");
  await w.typePair("http://localhost:8795", code);
} });
state("pair-pc-answers-hello", { ports: [8791], pre: () => mock(8795, "/dev/dropPair?on=1"), steps: (w) => w.typePair("http://localhost:8795", "AAAA-BBBB") });
state("pair-other-pcs-answer", { ports: [8791, 8792], steps: (w) => w.typePair("http://localhost:8803", "AAAA-BBBB") });
state("pair-tailscale-looks-off", { ports: [], extra: [deadPc(8803, "smu", "c0ffee0000000001", "Spare PC"), deadPc(8803, "tabgod", "c0ffee0000000002", "Back room PC")],
  ready: `/Tailscale looks off/.test(document.getElementById("list").textContent)`, steps: (w) => w.typePair("http://localhost:8803", "AAAA-BBBB") });
state("pair-first-pc-no-answer", { ports: [], steps: (w) => w.typePair("http://localhost:8803", "AAAA-BBBB") });
state("pair-no-network", { ports: [8791, 8792], steps: async (w) => {
  await w.showType();
  await w.d.offline(true);
  await w.fill("http://localhost:8793", "AAAA-BBBB");
  await w.d.evaluate(`document.getElementById("type-form").requestSubmit()`);
  await w.d.waitFor(shown("add-msg"), 15000, "pair answer");
} });
state("confirm-scanned", { ports: [8791, 8792], steps: (w) => w.scan(8793) });
state("confirm-scanned-no-name", { ports: [8791, 8792], steps: (w) => w.scan(8793, { name: "" }) });
state("confirm-code-refused", { ports: [8791, 8792], steps: async (w) => {
  await w.scan(8793, { code: "ZZZZ-ZZZZ" });
  await w.click("#confirm-btn", shown("add-msg"));
} });
state("paired-done-alerts-on", { ports: [8791, 8792], steps: async (w) => {
  await w.scan(8795);
  await w.click("#confirm-btn", `!!document.querySelector("#done-alerts .msg")`);
} });
state("paired-done-other-key", { ports: [8791, 8792], steps: async (w) => {
  await w.scan(8801);
  await w.click("#confirm-btn", `!!document.querySelector("#done-alerts .msg")`);
} });
state("paired-done-alerts-blocked", { ports: [8791, 8792], pushOn: false, perm: "denied", steps: async (w) => {
  await w.scan(8795);
  await w.click("#confirm-btn", `!!document.querySelector("#done-alerts .alert-step")`);
} });
state("paired-first-pc", { ports: [], pushOn: false, perm: "prompt", steps: async (w) => {
  await w.scan(8791);
  await w.click("#confirm-btn", shown("done-step"));
  await sleep(600);
} });

// ----- the list
state("home-one-pc", { ports: [8791] });
state("home-all", { ports: ALL });
state("home-tabgod-only", { ports: [8792] });
state("home-anyphone-only", { ports: [8799] });
state("home-smu-waits", { ports: KINDS });
state("home-legacy-pcs", { ports: [8791, 8792, 8793, 8799], pre: () => mock(8791, "/dev/legacy?on=1") });
state("home-offline", { ports: [8791, 8793], steps: async (w) => {
  await w.d.offline(true);
  await w.refreshNow();
  await w.d.waitFor(`/no internet connection/.test(document.getElementById("list").textContent)`, 15000, "no network words");
} });
state("home-pc-and-app-off", { ports: [8791, 8792, 8797, 8798],
  extra: [deadPc(8803, "smu", "c0ffee0000000001", "Spare PC"), deadPc(8803, "anyphone", "0edf48d4e7741b2c", "Office PC")],
  ready: `!!document.querySelector("#list .app-hint") && /answers|other PCs/.test(document.getElementById("list").textContent)` });
state("home-tailscale-off", { ports: [],
  extra: [deadPc(8803, "smu", "c0ffee0000000001", "Spare PC"), deadPc(8803, "tabgod", "c0ffee0000000002", "Back room PC")],
  ready: `/Tailscale looks off/.test(document.getElementById("list").textContent)` });
// A PC that stops answering in the middle of a run: a warning with a cross to clear it; two of them: Clear all too.
state("home-stopped-mid-run", { ports: [8791, 8792, 8793], steps: async (w) => {
  await mock(8793, "/dev/down?on=1");
  await w.refreshNow();
  await w.d.waitFor(`/Stopped answering mid-run/.test(document.getElementById("list").textContent)`, 15000, "mid-run warning");
} });
state("home-two-stopped-mid-run", { ports: [8791, 8792, 8793], steps: async (w) => {
  await mock(8791, "/dev/down?on=1");
  await mock(8793, "/dev/down?on=1");
  await w.refreshNow();
  await w.d.waitFor(`!document.getElementById("drops").hidden`, 15000, "Clear all");
} });
state("home-other-alert-key", { ports: [8791, 8793, 8801], ready: `/different alert key/.test(document.getElementById("list").textContent)` });
state("home-update-banner", { ports: ALL, steps: async (w) => {
  // A real update: the worker's file changes on the site, the open app is offered it.
  await w.d.go(SITE, LIST_READY);
  await w.d.waitFor(`navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)`, 30000, "worker in control");
  await mock(8791, "/dev/swbump?on=1");
  await w.d.evaluate(`navigator.serviceWorker.getRegistration().then((r) => r.update()).then(() => true)`);
  await w.d.waitFor(`!document.getElementById("update").hidden`, 30000, "update banner");
  w.d.swDirty = true;
}, sw: true });

// ----- alerts
state("alerts-off", { ports: ALL, pushOn: false, perm: "prompt" });
state("alerts-off-failed", { ports: ALL, subFail: true, pushOn: false, perm: "prompt", steps: async (w) => {
  await w.d.evaluate(`Object.defineProperty(Notification, "permission", { get: () => "granted", configurable: true }); true`);
  await w.d.evaluate(`document.querySelector("#alert-step .btn")?.click()`);
  await w.d.waitFor(`!!document.querySelector("#alert-step .alert-error")`, 20000, "alert error");
} });
state("alerts-blocked", { ports: ALL, pushOn: false, perm: "denied" });
state("alerts-install-safari", { ports: ALL, standalone: false, pushOn: false, perm: "prompt" });
state("alerts-old-ios", { ports: ALL, noPush: true, pushOn: false, perm: "prompt", ready: `!!document.querySelector("#alert-step .alert-step")` });
// 1.3: alerts were on with a key the PCs no longer use, and this browser won't subscribe again outside a tap
state("alerts-turn-on-again", { ports: [8791], subFail: true, pushOn: false, perm: "granted", store: { subKey: OLD_KEY },
  ready: `!!document.querySelector("#alert-step .again")` });
state("alerts-none-in-browser", { size: "1440", ports: ALL, noPush: true, pushOn: false, perm: "prompt", ready: `!!document.querySelector("#alert-step .alert-step")` });

// ----- details
state("detail-smu-needs", { ports: ALL, steps: (w) => w.clickRow("Office PC", "Gym list") });
state("detail-tabgod-needs", { ports: ALL, steps: (w) => w.clickRow("Spare room PC", "Profiles batch C") });
state("detail-running", { ports: ALL, steps: (w) => w.clickRow("Workshop PC", "Club members") });
state("detail-anyphone-needs", { ports: ALL, steps: (w) => w.clickRow("Phone rig", "SIM batch 4") });
// A task that has finished has no row on the list: it opens only from an alert's address (?pc=&app=&task=).
state("detail-finished-from-alert", { ports: ALL, steps: async (w) => {
  await w.d.go(`${SITE}?pc=${w.paired[8791].pc}&app=smu&task=t3`, `!document.getElementById("detail").hidden`);
} });
state("detail-learning", { ports: ALL, steps: (w) => w.clickRow("Spare room PC", "Book club") });
state("detail-long-names", { ports: ALL, steps: (w) => w.clickRow("Office workstation upstairs", "Spring community centre sign-ups and reminder emails for the over-60s group") });
for (const [id, task] of [["email-check", "Email check"], ["question", "Question box"], ["attention-retry", "Email step"],
  ["watching", "First watch"], ["finish-own", "My own sign-up"], ["iwm", "Club list"], ["iwm-own-notice", "Own notice"],
  ["fallback-sentence", "Old wording"], ["longest-sentences", "Sign Me Up: spring community centre sign-ups and reminder emails, over-60s group"]]) {
  state(`detail-kind-${id}`, { ports: KINDS, steps: (w) => w.clickRow("Front office PC", task) });
}
state("detail-answer-sent", { ports: ALL, steps: async (w) => {
  await w.clickRow("Office PC", "Gym list");
  await w.click('#detail-body [data-answer="do_it"]', `!!document.querySelector("#detail-body .answer-result.ok")`);
} });
for (const mode of ["busy", "refused", "server"]) {
  state(`detail-answer-${mode}`, { ports: KINDS, pre: () => mock(8802, `/dev/answer?mode=${mode}`), steps: async (w) => {
    await w.clickRow("Front office PC", "Email step");
    await w.click('#detail-body [data-answer="retry"]', `!!document.querySelector("#detail-body .answer-result.error")`);
  } });
}
state("detail-answer-already-answered", { ports: ALL, steps: async (w) => {
  await w.clickRow("Office PC", "Gym list");
  const q = await w.d.evaluate(`document.querySelector("#detail-body [data-answer]").dataset.q`);
  await w.answerNode(8791, q, "skip");
  await w.click('#detail-body [data-answer="do_it"]', `!!document.querySelector("#detail-body .answer-result.error")`);
} });
state("detail-task-gone", { ports: ALL, steps: async (w) => {
  await w.clickRow("Workshop PC", "Club members");
  await mock(8793, "/dev/hide?task=m1&on=1");
  await w.refreshNow();
  await w.d.waitFor(`/isn.t on the list any more/.test(document.getElementById("detail-body").textContent)`, 8000, "gone");
} });
state("quefix-live-out-of-order", { ports: ALL, steps: (w) => w.clickQf("Office PC") });
state("quefix-in-order-scan", { ports: ALL, steps: (w) => w.clickQf("Workshop PC") });
state("quefix-gone", { ports: ALL, steps: async (w) => {
  await w.clickQf("Office PC");
  await mock(8792, "/dev/quefix?scene=");
  await w.refreshNow();
  await w.d.waitFor(`/isn.t on any more/.test(document.getElementById("detail-body").textContent)`, 8000, "quefix gone");
} });

// ----- settings
state("settings-no-pcs", { ports: [], pushOn: false, perm: "prompt", steps: (w) => w.settings() });
state("settings-all", { ports: ALL, steps: (w) => w.settings() });
state("settings-alerts-off", { ports: ALL, pushOn: false, perm: "prompt", steps: (w) => w.settings() });
state("settings-devices-open", { ports: ALL, steps: async (w) => {
  await w.settings();
  await w.d.waitFor(`!![...document.querySelectorAll("#pc-list .btn")].find((b) => b.textContent === "Devices")`, 15000, "Devices button");
  await w.d.evaluate(`[...document.querySelectorAll("#pc-list .btn")].find((b) => b.textContent === "Devices")?.click()`);
  await w.d.waitFor(`!!document.querySelector("#pc-list .devs .row")`, 15000, "devices listed");
} });
state("settings-other-alert-key", { ports: [8791, 8793, 8801], steps: async (w) => {
  await w.settings();
  await w.d.waitFor(`!document.getElementById("push-key").hidden`, 20000, "key line");
} });
// 1.1 PCs: their status has no alert key, identity or watch field (they still give a key when pairing)
state("settings-legacy-pcs", { ports: [8791, 8793], pre: () => mock(8791, "/dev/legacy?on=1"), steps: (w) => w.settings() });
// 1.3: two apps removed on this device, kept off it until Show again
state("settings-hidden-apps", { ports: [8791], store: { hidden: ["tabgod|http://localhost:8792", "smu|http://localhost:8793"] },
  steps: (w) => w.settings() });

export const STATES = S;

// Brings one state up from nothing. Returns the world (helpers, the PCs this phone is paired with).
export async function setup(d, st, size = st.size) {
  await mock(8791, "/dev/reset");
  if (st.pre) await st.pre();
  const paired = {};
  for (const port of st.ports) paired[port] = await pairNode(port);
  await d.device(size);
  const v1 = { v: 1, deviceName: DEVICE, theme: st.theme || "dark", pcs: [...st.ports.map((p) => paired[p]), ...st.extra], ...st.store };
  await d.hooks({ standalone: st.standalone, pushOn: st.pushOn, noCamera: st.noCamera, noPush: st.noPush, subFail: st.subFail,
    seed: JSON.stringify(v1), seedId: String(Math.random()) });
  await d.permission(st.perm);
  await d.offline(false);
  await d.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  d.dialogPolicy = "accept";
  if (d.swDirty) {
    await d.go(`${ORIGIN}/letmeknow/manifest.webmanifest`, null, 20);
    await d.evaluate(`(async () => {
      for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
      for (const k of await caches.keys()) await caches.delete(k);
      return true; })()`);
    // The old worker goes only when no page uses it: a blank page first, so the next load starts with none.
    await d.go("about:blank", null, 800);
    d.swDirty = false;
  }
  d.errors.length = 0;
  d.logs.length = 0;
  d.dialogs.length = 0;
  await d.go(SITE, st.ready);
  for (let i = 0; i < 2 && !(await d.evaluate(st.ready).catch(() => false)); i++) {
    if (process.env.LMK_DEBUG) {
      console.log("  not ready:", st.id, JSON.stringify(await d.evaluate(`({ s: document.getElementById("summary")?.textContent, l: document.getElementById("list")?.innerText.slice(0, 200), href: location.href, lt: window.__lt, rs: document.readyState, res: performance.getEntriesByType("resource").map((r) => r.name.split("/").pop() + ":" + Math.round(r.responseEnd)).join(" "), nav: Math.round(performance.now()) })`).catch((e) => String(e))), JSON.stringify(d.errors), JSON.stringify(d.logs));
    }
    await d.go(SITE, st.ready);
  }
  const w = world(d, paired);
  if (st.steps) await st.steps(w);
  await d.settled();
  return w;
}
