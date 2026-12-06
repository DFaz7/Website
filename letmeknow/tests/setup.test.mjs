// node --test letmeknow/tests/setup.test.mjs
// First run and "can't reach": the Tailscale steps, why a PC doesn't answer, the alert-key warning; and the 1.2
// status fields: the PC's alert key kept for it, a 409 "key" answer, old PCs unchanged.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ApiError } from "../lib/api.mjs";
import * as push from "../lib/push.mjs";
import * as setup from "../lib/setup.mjs";
import { normalizeStatus } from "../lib/status.mjs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const keyOf = (fill) => Buffer.from([4, ...new Array(64).fill(fill)]).toString("base64url");
const KEY_A = keyOf(1);
const KEY_B = keyOf(2);

// ---------- Why a PC can't be reached ----------

const app = (key, pc, ok, hello = null) => ({ key, pc, ok, hello });

test("no network here: every PC that didn't answer says so, nothing else is asked", () => {
  const why = setup.reachCauses({ online: false, apps: [app("smu:zb", "zb", false), app("smu:m1", "m1", false)] });
  assert.deepEqual([...why], [["smu:zb", "network"], ["smu:m1", "network"]]);
});

test("no PC answers anything: Tailscale looks off here (with two PCs or more to tell by)", () => {
  const why = setup.reachCauses({ apps: [app("smu:zb", "zb", false, false), app("tabgod:m1", "m1", false, false)] });
  assert.deepEqual([...why.values()], ["tailscale", "tailscale"]);
  // one PC only: Tailscale here and that PC can't be told apart
  assert.deepEqual([...setup.reachCauses({ apps: [app("smu:zb", "zb", false, false)] }).values()], ["unknown"]);
  // two apps on one PC are still one PC
  assert.deepEqual([...setup.reachCauses({ apps: [app("smu:zb", "zb", false, false), app("tabgod:zb", "zb", false, false)] }).values()],
    ["unknown", "unknown"]);
});

test("other PCs answer, this one doesn't: that PC; its other app answers: that app; hello answers: slow", () => {
  const why = setup.reachCauses({ apps: [
    app("smu:zb", "zb", true), // answered its status
    app("tabgod:zb", "zb", false, false), // same PC, no answer: TabGod isn't open
    app("smu:m1", "m1", false, false), // another PC, nothing: that PC is off
    app("smu:m2", "m2", false, true), // hello answers, status didn't
  ] });
  assert.deepEqual(Object.fromEntries(why), { "tabgod:zb": "app", "smu:m1": "pc", "smu:m2": "slow" });
  // a refused token is an answer too (the caller passes ok for anything but "offline"); all fine: nothing to say
  assert.equal(setup.reachCauses({ apps: [app("smu:zb", "zb", true)] }).size, 0);
});

test("each cause has its own words with the next step; the PC, app and device are named", () => {
  const opts = { device: "the farm PC", app: "tabgod", here: "this iPhone" };
  const t = Object.fromEntries(["network", "tailscale", "pc", "app", "slow", "unknown"].map((c) => [c, setup.reachHint(c, opts)]));
  assert.match(t.network, /^This iPhone has no internet connection\. Turn on Wi-Fi or mobile data\.$/);
  assert.match(t.tailscale, /Tailscale looks off on this iPhone\. Open the Tailscale app here/);
  assert.match(t.pc, /Your other PCs answer, so Tailscale works here\. Check that the farm PC is on and awake/);
  assert.match(t.app, /^the farm PC answers, but TabGod on it doesn't\. Open TabGod on the farm PC\.$/);
  assert.match(t.slow, /TabGod on the farm PC answers, but its status didn't come through/);
  assert.match(t.unknown, /Tailscale is on, here and on the farm PC/);
  assert.equal(new Set(Object.values(t)).size, 6);
});

test("pairing with no answer: no network, that PC answers, other PCs answer, none answer, first PC", () => {
  const here = "this iPad";
  assert.match(setup.pairReachText({ online: false, here }), /^This iPad has no internet connection/);
  assert.match(setup.pairReachText({ helloOk: true }), /^That PC answers, but the pairing didn't go through/);
  assert.match(setup.pairReachText({ othersOk: true, others: 2 }), /^Your other PCs answer, so Tailscale works here\. Check the address/);
  assert.match(setup.pairReachText({ others: 2, here }), /Tailscale looks off on this iPad/);
  assert.match(setup.pairReachText({}), /^Can't reach that PC\. Check the address, that Tailscale is on here and on the PC with the same account/);
});

test("the app asks /v1/hello (no token) when a status or pairing gets no answer, and says why", () => {
  const api = read("../lib/api.mjs");
  assert.match(api, /export const hello = \(base\) => call\(base, "\/v1\/hello"/);
  const js = read("../app.js");
  assert.match(js, /await api\.hello\(p\.url\)/);
  assert.match(js, /e\.kind === "offline" \? await pairReach\(p\.url\)/);
  assert.match(js, /const why = a\.state === "dropped" \|\| a\.state === "offline" \? reachWhy\.get\(a\.key\) : "";/);
  assert.match(js, /setup\.reachHint\(why, \{ device: g\.name/);
  // said openly only when a PC stopped answering mid-run or was just paired (setting up); else behind "Why?"
  assert.match(js, /const open = a\.state === "dropped" \|\| \(a\.state === "offline" && settingUp\(a\.key, now\)\);/);
  assert.match(js, /const SETTING_UP_MS = 10 \* 60_000;/);
  // no network and Tailscale off are said once, not on every card
  assert.match(js, /\["network", "tailscale"\]\.includes\(why\) && saidOnce\.has\(why\)/);
  assert.match(js, /code: "That PC answers, but the code didn't work/);
  assert.match(js, /answers, but no longer knows this device/);
});

// ---------- First run ----------

test("first run: Tailscale on the PC and here, the same account, then pair; guide address in one constant", () => {
  assert.equal(setup.GUIDE, "https://dmf-downloads.dmftrading.workers.dev/start");
  assert.equal(setup.GUIDE_PHONE, `${setup.GUIDE}#tailscale-phone`);
  assert.equal(setup.TAILSCALE_DOWNLOAD, "https://tailscale.com/download");
  const html = read("../index.html");
  const tpl = /<template id="empty-tpl">([\s\S]*?)<\/template>/.exec(html)[1];
  assert.equal((tpl.match(/<li>/g) || []).length, 3);
  assert.match(tpl, /Install <b>Tailscale<\/b> on the PC and on this/);
  assert.match(tpl, /same account/);
  assert.match(tpl, /HTTPS Certificates/);
  assert.match(tpl, /data-link="tailscale"[^>]*>Get Tailscale</);
  assert.match(tpl, /data-link="guide"[^>]*>Setup help<span>[^<]*downloads password/);
  assert.match(tpl, /data-only="android"[^>]*>On Android, add it to your Home screen: Chrome menu/);
  assert.match(tpl, /data-only="ios"[^>]*>iPhone and iPad run one VPN at a time/);
  assert.match(tpl, /refreshes only while it's open/);
  for (const f of ["../app.js", "../index.html", "../lib/status.mjs"]) {
    assert.ok(!read(f).includes("dmf-downloads.dmftrading.workers.dev"), `${f}: the guide address lives in lib/setup.mjs only`);
  }
});

test("in an iPhone Safari tab the card shows only the Home Screen steps: its own steps and button are hidden", () => {
  const html = read("../index.html");
  const tpl = /<template id="empty-tpl">([\s\S]*?)<\/template>/.exec(html)[1];
  assert.match(tpl, /<ol class="steps setup-steps" data-setup>/);
  assert.match(tpl, /data-add data-setup>Add a PC</);
  assert.match(tpl, /data-install-only/);
  const js = read("../app.js");
  assert.match(js, /const install = supported === "install";\n {2}for \(const n of node\.querySelectorAll\("\[data-setup\]"\)\) if \(install\) n\.hidden = true;/);
});

test("platforms: iPhone and iPad (also as Macintosh with touch), Android, others", () => {
  assert.equal(setup.platformOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)"), "ios");
  assert.equal(setup.platformOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5), "ios");
  assert.equal(setup.platformOf("Mozilla/5.0 (Linux; Android 15; Pixel 9)"), "android");
  assert.equal(setup.platformOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), "");
});

// ---------- The alert key ----------

test("a different alert key: says which PCs' alerts reach this device, and that one device takes one key", () => {
  assert.equal(setup.nameList(["Office PC"]), "Office PC");
  assert.equal(setup.nameList(["A", "B", "A", "C"]), "A, B and C");
  const w = setup.keyWarning("the farm PC", ["your laptop", "the office PC"]);
  assert.match(w, /^the farm PC uses a different alert key from your laptop and the office PC, so its alerts can't reach this device\. /);
  assert.match(w, /A device gets alerts from one alert key only: alerts from your laptop and the office PC reach it\./);
  assert.match(w, /status still shows here/);
  assert.doesNotMatch(w, /Use one alert key/);
  // several PCs with another key: one warning for all of them; many PCs with the key: "your other PCs"
  const many = setup.keyWarning(["Farm PC", "Back room PC"], ["A", "B", "C"]);
  assert.match(many, /^Farm PC and Back room PC use a different alert key from your other PCs, so their alerts can't reach this device\./);
  assert.match(many, /Their status still shows here\.$/);
});

test("Settings shows the key warning as its own amber line, apart from the alerts note", () => {
  const html = read("../index.html");
  assert.match(html, /<p class="foot" id="push-foot">[^<]*<\/p>\n\s*<p class="foot warn" id="push-key" hidden><\/p>/);
  const js = read("../app.js");
  assert.match(js, /\$\("push-key"\)\.textContent = lines\.join/);
  assert.doesNotMatch(js, /note \+= /);
  assert.match(read("../app.css"), /\.foot\.warn \{ color: var\(--amber\)/);
});

test("the alerts wording of PROTOCOL 1.2 (Step 1): on, no PC, PC without a key, key changed", () => {
  const js = read("../app.js");
  const html = read("../index.html");
  assert.ok(html.includes("You get an alert when a PC needs you, a run finishes or stops, or a PC goes quiet mid-run."));
  assert.ok(js.includes("Pair SMU, TabGod or AnyPhone first: alerts turn on as you pair."));
  assert.ok(js.includes("`${n} can't send alerts yet. Update ${setup.nameList(apps)} on it.`"));
  // (1.3) a moved key: one line and a Turn on button, in the list and in Settings
  assert.ok(js.includes('title.textContent = "Alerts need turning on again";'));
  assert.ok(js.includes('button("Turn on", "btn small", () => turnOnAlerts(b))'));
  assert.ok(js.includes("`The alert key on ${keyChangedOn || \"your PCs\"} changed. Tap Turn on.`"));
  assert.ok(!js.includes("Use one alert key"));
});

// ---------- PROTOCOL 1.2: status fields, the subscription's key ----------

test("status 1.2: vapid_public_key, identity and watch are read when there; an old PC's status has none", () => {
  const s = normalizeStatus({ app: "smu", device: { name: "PC" }, tasks: [], vapid_public_key: KEY_A, watch: "watching",
    identity: { key_id: "21349257ab97db43", share: false, managed: false, others: 2 } });
  assert.equal(s.vapid, KEY_A);
  assert.deepEqual(s.identity, { keyId: "21349257ab97db43", share: false, managed: false, others: 2 });
  assert.equal(s.watch, "watching");
  const old = normalizeStatus({ app: "smu", device: { name: "PC" }, tasks: [] });
  assert.deepEqual([old.vapid, old.identity, old.watch], [null, null, null]);
  const odd = normalizeStatus({ vapid_public_key: 7, identity: { key_id: "nope" }, watch: "sometimes" });
  assert.deepEqual([odd.vapid, odd.identity, odd.watch], [null, null, null]);
  assert.equal(normalizeStatus({ vapid_public_key: "" }).vapid, "");
});

const pcs = () => [
  { key: "smu:a", pc: "a", vapid: KEY_A, pushEndpoint: "https://web.push.apple.com/sub1" },
  { key: "tabgod:a", pc: "a", vapid: KEY_A, pushEndpoint: "https://web.push.apple.com/sub1" },
  { key: "smu:b", pc: "b", vapid: KEY_B, pushEndpoint: "" },
];

test("status key: an old PC (no field) or the same key changes nothing", () => {
  assert.equal(push.keyFromStatus(pcs(), "smu:a", { app: "smu" }), null);
  assert.equal(push.keyFromStatus(pcs(), "smu:a", { vapid_public_key: KEY_A }), null);
  assert.equal(push.keyFromStatus(pcs(), "smu:a", null), null);
  assert.equal(push.keyFromStatus(pcs(), "nope", { vapid_public_key: KEY_B }), null);
});

test("status key: a new key is kept; when it is this device's alert key the subscription is sent again", () => {
  // smu:b moves to the shared key: it dropped its subscriptions with the old key, so it is sent this device's again
  assert.deepEqual(push.keyFromStatus(pcs(), "smu:b", { vapid_public_key: KEY_A }), { vapid: KEY_A, pushEndpoint: "" });
  // smu:a moves away from the key most PCs share: kept; the next sync tells it to stop
  const more = [...pcs(), { key: "anyphone:c", pc: "c", vapid: KEY_A, pushEndpoint: "" },
    { key: "smu:d", pc: "d", vapid: KEY_A, pushEndpoint: "" }];
  assert.deepEqual(push.keyFromStatus(more, "smu:a", { vapid_public_key: KEY_B }), { vapid: KEY_B });
  // ... unless that makes its new key the one most PCs share: then this device follows it
  assert.deepEqual(push.keyFromStatus(pcs(), "smu:a", { vapid_public_key: KEY_B }), { vapid: KEY_B, pushEndpoint: "" });
  // a PC with no key now
  assert.deepEqual(push.keyFromStatus(pcs(), "smu:b", { vapid_public_key: "" }), { vapid: "" });
});

test("PUT /v1/devices/me carries the key the subscription was made with; null carries none", async () => {
  const bodies = [];
  const setMe = async (pc, body) => {
    bodies.push([pc.key, body]);
    return { ok: true };
  };
  const list = pcs().map((p) => ({ ...p, pushEndpoint: "" }));
  list[2].pushEndpoint = "https://web.push.apple.com/old";
  const sub = { endpoint: "https://web.push.apple.com/sub2", toJSON: () => ({ endpoint: "https://web.push.apple.com/sub2", keys: {} }) };
  const r = await push.syncPcs(list, sub, KEY_A, setMe);
  const by = Object.fromEntries(bodies);
  assert.equal(by["smu:a"].vapid_public_key, KEY_A);
  assert.equal(by["smu:a"].push.endpoint, "https://web.push.apple.com/sub2");
  assert.deepEqual(by["smu:b"], { push: null });
  assert.deepEqual(r.rekeyed, []);
});

test("409 key: the PC's own key is kept for it and the sync says so; any other refusal is tried again later", async () => {
  const setMe = async (pc) => {
    if (pc.key === "smu:a") throw new ApiError("key", 409, { error: "key", vapid_public_key: KEY_B });
    if (pc.key === "tabgod:a") throw new ApiError("http", 500, null);
    return { ok: true };
  };
  const list = pcs().map((p) => ({ ...p, pushEndpoint: "" }));
  const sub = { endpoint: "https://web.push.apple.com/sub2", toJSON: () => ({ endpoint: "https://web.push.apple.com/sub2" }) };
  const r = await push.syncPcs(list, sub, KEY_A, setMe);
  assert.deepEqual(r.rekeyed, ["smu:a"]);
  assert.deepEqual(r.patches.find(([k]) => k === "smu:a"), ["smu:a", { vapid: KEY_B, pushEndpoint: "" }]);
  assert.deepEqual(r.failed, [["tabgod:a", "http"]]);
});

test("the api names a 409 key answer, and keeps the PC's body", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 409, json: async () => ({ error: "key", vapid_public_key: KEY_B }) });
  try {
    const { setMe } = await import("../lib/api.mjs");
    await assert.rejects(setMe({ url: "https://pc.tail1.ts.net", token: "t" }, { push: null }),
      (e) => e.kind === "key" && e.status === 409 && e.data.vapid_public_key === KEY_B);
  } finally {
    globalThis.fetch = realFetch;
  }
});
