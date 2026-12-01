// node --test letmeknow/tests/network.test.mjs
// Protocol 1.3 on the phone: this device's id, the owner's apps adding each other (merging the lists, the hidden
// list, the rate rules, no pairing again after a 401), and the alert key following the PCs' shared key.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as api from "../lib/api.mjs";
import { ApiError } from "../lib/api.mjs";
import * as net from "../lib/network.mjs";
import * as push from "../lib/push.mjs";
import * as store from "../lib/store.mjs";

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 11, 1, 22, 0, 0);
const TN = "tail9a10e5.ts.net";
const url = (host, port = "") => `https://${host}.${TN}${port ? `:${port}` : ""}`;
const item = (app, host, port = "") => ({ app, url: url(host, port), host });
const entry = (app, host, port = "", extra = {}) => ({ key: `${app}:${host}`, app, url: url(host, port), pc: host,
  name: host.toUpperCase(), token: `t-${app}-${host}`, deviceId: "d_1", vapid: "", pushEndpoint: "", phoneSent: true, ...extra });
const err = (kind, status = 0, data = null) => new ApiError(kind, status, data);
const reply = (app, host) => ({ token: `new-${app}-${host}`, device_id: "d_9", app, pc: { id: `${host}-id`, name: host.toUpperCase() },
  vapid_public_key: "" });

// A sync with fake PCs: `lists` maps an entry key to its list (or an error to throw), pairs answer from `pairs`.
function world({ pcs, lists = {}, pairs = {}, hidden = [], skip = {}, now = T0, max } = {}) {
  const w = { pcs: [...pcs], hidden: [...hidden], calls: [], paired: [], phones: [], open: 0, most: 0 };
  w.run = (over = {}) => net.syncNetwork({
    pcs: w.pcs, hidden: w.hidden, skip, now, ...(max ? { max } : {}),
    network: async (pc) => {
      w.calls.push(pc.key);
      const l = lists[pc.key];
      if (l instanceof Error) throw l;
      return l === undefined ? { apps: [] } : l;
    },
    setPhone: async (pc) => {
      w.phones.push(pc.key);
    },
    pairOwn: async (u) => {
      w.open++;
      w.most = Math.max(w.most, w.open);
      await new Promise((r) => setTimeout(r, 1));
      w.open--;
      w.paired.push(u);
      const a = pairs[u];
      if (a instanceof Error) throw a;
      return a;
    },
    stored: async (it, r) => {
      w.pcs.push({ ...net.pairedEntry({ app: it.app, url: it.url, pc: "", name: "" }, r, now), key: `${it.app}:${it.host}` });
    },
    current: () => ({ pcs: w.pcs, hidden: w.hidden }),
    ...over,
  });
  return w;
}

// ---------- This device's id ----------

test("phone id: 16 lower-case hex characters from 8 random bytes, made with the browser's crypto", () => {
  assert.equal(net.makePhoneId(() => new Uint8Array([0, 1, 0xab, 0xcd, 0xef, 0x10, 0xff, 0x7f])), "0001abcdef10ff7f");
  for (let i = 0; i < 50; i++) assert.match(net.makePhoneId(), /^[0-9a-f]{16}$/);
  assert.notEqual(net.makePhoneId(), net.makePhoneId());
  assert.ok(net.validPhoneId("0123456789abcdef"));
  for (const bad of ["", "0123456789ABCDEF", "0123456789abcde", "0123456789abcdef0", "0123456789abcdeg", null, 12]) {
    assert.ok(!net.validPhoneId(bad), String(bad));
  }
});

test("the id goes with every pairing, by code and own; an own pairing carries no code", async () => {
  const realFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (u, o) => {
    sent.push([u, JSON.parse(o.body)]);
    return { ok: true, status: 200, json: async () => ({ token: "t" }) };
  };
  try {
    await api.pair("https://df6.x.ts.net", "K7Q2-9XMP", "iPhone", "0123456789abcdef");
    await api.pairOwn("https://df7.x.ts.net:8443", "iPhone", "0123456789abcdef");
    await api.pair("https://df6.x.ts.net", "K7Q2-9XMP", "iPhone");
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(sent, [
    ["https://df6.x.ts.net/v1/pair", { code: "K7Q2-9XMP", device_name: "iPhone", phone: "0123456789abcdef" }],
    ["https://df7.x.ts.net:8443/v1/pair", { own: true, device_name: "iPhone", phone: "0123456789abcdef" }],
    ["https://df6.x.ts.net/v1/pair", { code: "K7Q2-9XMP", device_name: "iPhone" }],
  ]);
});

test("403 own is its own refusal; 403 code and other 403s are as before", async () => {
  const realFetch = globalThis.fetch;
  const answer = (status, body) => async () => ({ ok: false, status, json: async () => body });
  try {
    globalThis.fetch = answer(403, { error: "own" });
    await assert.rejects(api.network({ url: "https://df6.x.ts.net", token: "t" }), (e) => e.kind === "own" && e.status === 403);
    globalThis.fetch = answer(403, { error: "code" });
    await assert.rejects(api.pair("https://df6.x.ts.net", "K7Q2-9XMP", "iPhone", "0123456789abcdef"), (e) => e.kind === "code");
    globalThis.fetch = answer(403, { error: "origin" });
    await assert.rejects(api.network({ url: "https://df6.x.ts.net", token: "t" }), (e) => e.kind === "http" && e.status === 403);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the id, the hidden list and the refused addresses are kept with the pairings; bad stored values start empty", () => {
  const mem = new Map();
  const realLs = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)) };
  try {
    const s = store.load();
    assert.deepEqual([s.phoneId, s.hidden, s.ownSkip, s.subKey], ["", [], {}, ""]);
    store.save({ ...s, phoneId: "0123456789abcdef", hidden: ["smu|https://df6.x.ts.net"], ownSkip: { a: 1 }, subKey: "k" });
    const back = store.load();
    assert.equal(back.phoneId, "0123456789abcdef");
    assert.deepEqual(back.hidden, ["smu|https://df6.x.ts.net"]);
    assert.deepEqual(back.ownSkip, { a: 1 });
    assert.equal(back.subKey, "k");
    // a 2.4 store (no new fields), and broken ones
    mem.set("lmk.v1", JSON.stringify({ v: 1, deviceName: "iPhone", theme: "dark", pcs: [] }));
    assert.deepEqual(store.load().hidden, []);
    mem.set("lmk.v1", JSON.stringify({ v: 1, pcs: [], hidden: "x", ownSkip: [1], subKey: 5 }));
    const fixed = store.load();
    assert.deepEqual([fixed.hidden, fixed.ownSkip, fixed.subKey], [[], {}, ""]);
  } finally {
    globalThis.localStorage = realLs;
  }
});

// ---------- Reading and merging the lists ----------

test("a list keeps known apps on the same tailnet at their own port, in lower case, without a trailing slash", () => {
  const from = url("df6");
  const raw = { apps: [
    { app: "smu", url: "https://DF6.tail9a10e5.ts.net/", host: "df6" },
    { app: "tabgod", url: url("df7", "8443"), host: "df7" },
    { app: "anyphone", url: url("df7", "8444") }, // no host: the address's first label
    { app: "tabgod", url: url("df8") }, // TabGod's list entry on SMU's port
    { app: "smu", url: "https://df9.tail0000ff.ts.net", host: "df9" }, // another tailnet
    { app: "smu", url: "http://df9.tail9a10e5.ts.net", host: "df9" }, // not https
    { app: "smu", url: "https://evil.example.com", host: "evil" },
    { app: "other", url: url("df9"), host: "df9" },
    { app: "smu", url: 5 }, null, "x",
    { app: "smu", url: url("df5"), host: "bad host!" },
  ] };
  assert.deepEqual(net.parseNetwork(raw, from), [
    { app: "smu", url: url("df6"), host: "df6" },
    { app: "tabgod", url: url("df7", "8443"), host: "df7" },
    { app: "anyphone", url: url("df7", "8444"), host: "df7" },
    { app: "smu", url: url("df5"), host: "df5" },
  ]);
  // nothing usable: an answer that isn't a list, or a list from an address that isn't on a tailnet
  assert.deepEqual(net.parseNetwork(null, from), []);
  assert.deepEqual(net.parseNetwork({ apps: "x" }, from), []);
  assert.deepEqual(net.parseNetwork(raw, "https://my.example.com"), []);
  // the test PCs: this computer only, and only from one of them
  const local = { apps: [{ app: "tabgod", url: "http://localhost:8792", host: "office" }, { app: "smu", url: url("df6") }] };
  assert.deepEqual(net.parseNetwork(local, "http://localhost:8791"), [{ app: "tabgod", url: "http://localhost:8792", host: "office" }]);
  assert.deepEqual(net.parseNetwork(local, url("df6")), [{ app: "smu", url: url("df6"), host: "df6" }]);
  // at most 64 read from one list
  const many = { apps: Array.from({ length: 80 }, (_, i) => ({ app: "smu", url: url(`pc${i}`) })) };
  assert.equal(net.parseNetwork(many, from).length, 64);
});

test("lists merge by app and address in lower case: each app on each PC once, first list first", () => {
  const a = [item("smu", "df6"), item("tabgod", "df7", "8443")];
  const b = [{ app: "smu", url: url("DF6").toUpperCase().replace("HTTPS", "https"), host: "df6" }, item("smu", "df7"),
    item("tabgod", "df6", "8443")];
  const m = net.mergeNetworks([a, b, [], undefined]);
  assert.deepEqual(m.map((x) => net.appKey(x.app, x.url)), [
    `smu|${url("df6")}`, `tabgod|${url("df7", "8443")}`, `smu|${url("df7")}`, `tabgod|${url("df6", "8443")}`,
  ]);
  // the same address with another app is another entry
  assert.equal(net.mergeNetworks([[item("smu", "df6")], [{ ...item("smu", "df6"), app: "tabgod" }]]).length, 2);
});

test("hidden: removing hides app and address (any case), once; pairing by code shows it again; the list is capped", () => {
  let h = net.hide([], "tabgod", url("DF7", "8443").replace("df7", "DF7"));
  h = net.hide(h, "tabgod", url("df7", "8443"));
  assert.deepEqual(h, [`tabgod|${url("df7", "8443")}`]);
  assert.deepEqual(net.toAdd({ items: [item("tabgod", "df7", "8443"), item("smu", "df7")], pcs: [], hidden: h }).map((x) => x.app), ["smu"]);
  // hiding one app on a PC hides only that one
  assert.equal(net.toAdd({ items: [item("smu", "df7")], pcs: [], hidden: h }).length, 1);
  assert.deepEqual(net.unhide(h, "tabgod", url("df7", "8443")), []);
  assert.deepEqual(net.unhide(h, "smu", url("df7")), h);
  let big = [];
  for (let i = 0; i < 230; i++) big = net.hide(big, "smu", url(`pc${i}`));
  assert.equal(big.length, 200);
  assert.equal(big[199], `smu|${url("pc229")}`);
});

test("a stored entry matches by app and address in any case; nothing is hidden by default", () => {
  const pcs = [{ ...entry("smu", "df6"), url: url("df6").replace("df6", "DF6") }];
  assert.ok(net.isStored(pcs, item("smu", "df6")));
  assert.ok(!net.isStored(pcs, item("tabgod", "df6", "8443")));
  assert.deepEqual(net.toAdd({ items: [item("smu", "df6"), item("tabgod", "df6", "8443")], pcs }).map((x) => x.app), ["tabgod"]);
});

test("a pairing answer makes the same entry for a code and an own pairing", () => {
  const r = { token: "tok", device_id: "d_1", app: "tabgod", pc: { id: "pcid", name: "DF7" }, vapid_public_key: "KEY" };
  assert.deepEqual(net.pairedEntry({ app: "tabgod", url: url("df7", "8443"), pc: "", name: "" }, r, T0), {
    app: "tabgod", url: url("df7", "8443"), pc: "pcid", name: "DF7", token: "tok", deviceId: "d_1", vapid: "KEY",
    pushEndpoint: "", pairedAt: T0, rotatedAt: T0,
  });
  // an old PC that doesn't say its app: the QR's, else the port's
  const old = net.pairedEntry({ app: null, url: url("df7", "8444"), pc: "q", name: "Q" }, { token: "t" }, T0);
  assert.deepEqual([old.app, old.pc, old.name, old.vapid], ["anyphone", "q", "Q", ""]);
});

// ---------- One sync ----------

test("a sync pairs every listed app this device doesn't have, one at a time, and keeps each as it comes", async () => {
  const w = world({
    pcs: [entry("smu", "df6")],
    lists: { "smu:df6": { apps: [item("smu", "df6"), item("tabgod", "df6", "8443"), item("smu", "df7"), item("tabgod", "df7", "8443")] } },
    pairs: { [url("df6", "8443")]: reply("tabgod", "df6"), [url("df7")]: reply("smu", "df7"), [url("df7", "8443")]: reply("tabgod", "df7") },
  });
  const r = await w.run();
  assert.deepEqual(w.paired, [url("df6", "8443"), url("df7"), url("df7", "8443")]);
  assert.equal(w.most, 1, "never two pairings at once");
  assert.deepEqual(r.added.map((a) => `${a.app} on ${a.name}`), ["tabgod on DF6", "smu on DF7", "tabgod on DF7"]);
  assert.equal(w.pcs.length, 4);
  assert.equal(w.pcs[3].token, "new-tabgod-df7");
  // the next sync has nothing to add
  const again = await w.run();
  assert.equal(w.paired.length, 3);
  assert.deepEqual(again.added, []);
});

test("every paired entry is asked in parallel, and their lists are merged before anything is paired", async () => {
  const w = world({
    pcs: [entry("smu", "df6"), entry("tabgod", "df7", "8443")],
    lists: {
      "smu:df6": { apps: [item("smu", "df6"), item("anyphone", "df6", "8444")] },
      "tabgod:df7": { apps: [item("anyphone", "df6", "8444"), item("smu", "df8")] },
    },
    pairs: { [url("df6", "8444")]: reply("anyphone", "df6"), [url("df8")]: reply("smu", "df8") },
  });
  await w.run();
  assert.deepEqual(w.calls.sort(), ["smu:df6", "tabgod:df7"]);
  assert.deepEqual(w.paired, [url("df6", "8444"), url("df8")], "each app once");
});

test("404: that app has no list; it isn't asked again for 24 hours", async () => {
  const pcs = [entry("smu", "df6"), entry("tabgod", "df7", "8443")];
  const w = world({ pcs, lists: { "smu:df6": err("http", 404, { error: "not found" }) } });
  const r = await w.run();
  assert.deepEqual(r.patches, [["smu:df6", { netOffUntil: T0 + DAY }]]);
  const later = pcs.map((p) => (p.key === "smu:df6" ? { ...p, netOffUntil: T0 + DAY } : p));
  const w2 = world({ pcs: later, now: T0 + DAY - 1 });
  await w2.run();
  assert.deepEqual(w2.calls, ["tabgod:df7"]);
  const w3 = world({ pcs: later, now: T0 + DAY + 1 });
  await w3.run();
  assert.deepEqual(w3.calls.sort(), ["smu:df6", "tabgod:df7"]);
});

test("403 own, no answer or a 401 on a list: skipped this time only, nothing kept", async () => {
  for (const e of [err("own", 403, { error: "own" }), err("offline"), err("token", 401), err("http", 500)]) {
    const w = world({ pcs: [entry("smu", "df6")], lists: { "smu:df6": e } });
    const r = await w.run();
    assert.deepEqual([r.patches, r.added, w.paired], [[], [], []], e.kind);
    const w2 = world({ pcs: [entry("smu", "df6")], lists: { "smu:df6": e } });
    await w2.run();
    assert.deepEqual(w2.calls, ["smu:df6"], `${e.kind}: asked again next time`);
  }
});

test("403 own on an own pairing: that address isn't tried again for an hour, others go on", async () => {
  const lists = { "smu:df6": { apps: [item("tabgod", "df7", "8443"), item("smu", "df7")] } };
  const pairs = { [url("df7", "8443")]: err("own", 403, { error: "own" }), [url("df7")]: reply("smu", "df7") };
  const w = world({ pcs: [entry("smu", "df6")], lists, pairs });
  const r = await w.run();
  assert.deepEqual(w.paired, [url("df7", "8443"), url("df7")]);
  assert.deepEqual(r.skip, { [`tabgod|${url("df7", "8443")}`]: T0 + HOUR });
  assert.deepEqual(r.added.map((a) => a.app), ["smu"]);
  // within the hour: not tried; after it: tried again (the refused one only: the other is stored now)
  const w2 = world({ pcs: w.pcs, lists, pairs, skip: r.skip, now: T0 + HOUR - 1 });
  const r2 = await w2.run();
  assert.deepEqual(w2.paired, []);
  assert.deepEqual(r2.skip, r.skip);
  const w3 = world({ pcs: w.pcs, lists, pairs, skip: r.skip, now: T0 + HOUR + 1 });
  const r3 = await w3.run();
  assert.deepEqual(w3.paired, [url("df7", "8443")]);
  assert.equal(r3.skip[`tabgod|${url("df7", "8443")}`], T0 + 2 * HOUR + 1);
  // refusals past their hour are dropped from the kept map
  assert.deepEqual(net.liveSkips({ a: T0 - 1, b: T0 + 5, c: "x" }, T0), { b: T0 + 5 });
});

test("a full device list waits an hour too; a slow-down or no answer is tried at the next sync", async () => {
  const lists = { "smu:df6": { apps: [item("smu", "df7"), item("smu", "df8"), item("smu", "df9")] } };
  const pairs = { [url("df7")]: err("full", 409), [url("df8")]: err("slow", 429), [url("df9")]: err("offline") };
  const r = await world({ pcs: [entry("smu", "df6")], lists, pairs }).run();
  assert.deepEqual(Object.keys(r.skip), [`smu|${url("df7")}`]);
  assert.deepEqual(r.added, []);
});

test("at most 20 pairings per sync, the rest at the next one", async () => {
  const apps = Array.from({ length: 30 }, (_, i) => item("smu", `pc${String(i).padStart(2, "0")}`));
  const pairs = Object.fromEntries(apps.map((a) => [a.url, reply("smu", a.host)]));
  const w = world({ pcs: [entry("smu", "df6")], lists: { "smu:df6": { apps } }, pairs });
  const r = await w.run();
  assert.equal(w.paired.length, 20);
  assert.equal(r.added.length, 20);
  await w.run();
  assert.equal(w.paired.length, 30);
  // refused tries count too: no sync makes more than 20 pairing calls
  const refused = Object.fromEntries(apps.map((a) => [a.url, err("own", 403)]));
  const w2 = world({ pcs: [entry("smu", "df6")], lists: { "smu:df6": { apps } }, pairs: refused });
  await w2.run();
  assert.equal(w2.paired.length, 20);
});

test("an entry refused with 401 is never paired again by itself, even when another app lists it", async () => {
  // TabGod on DF7 forgot this phone (removed on the owner's PCs): its entry gets 401 and shows Pair again.
  const pcs = [entry("smu", "df6"), entry("tabgod", "df7", "8443", { token: "dead" })];
  const w = world({
    pcs,
    lists: { "smu:df6": { apps: [item("smu", "df6"), item("tabgod", "df7", "8443")] }, "tabgod:df7": err("token", 401) },
    pairs: { [url("df7", "8443")]: reply("tabgod", "df7") },
  });
  const r = await w.run();
  assert.deepEqual(w.paired, []);
  assert.deepEqual(r.patches, []);
  assert.equal(w.pcs.find((p) => p.key === "tabgod:df7").token, "dead");
});

test("hidden apps aren't paired; an app paired or hidden during the sync is left alone", async () => {
  const lists = { "smu:df6": { apps: [item("tabgod", "df6", "8443"), item("smu", "df7"), item("tabgod", "df7", "8443")] } };
  const pairs = { [url("df6", "8443")]: reply("tabgod", "df6"), [url("df7")]: reply("smu", "df7"), [url("df7", "8443")]: reply("tabgod", "df7") };
  const w = world({ pcs: [entry("smu", "df6")], lists, pairs, hidden: [`tabgod|${url("df6", "8443")}`] });
  // While the first pairing is going, SMU on DF7 is paired by code and TabGod on DF7 is hidden.
  const r = await w.run({
    pairOwn: async (u) => {
      w.paired.push(u);
      w.pcs.push(entry("smu", "df7"));
      w.hidden.push(`tabgod|${url("df7", "8443")}`);
      return pairs[u];
    },
  });
  assert.deepEqual(w.paired, [url("df7")]);
  assert.equal(r.added.length, 1);
});

test("this device's id goes once to each app that speaks 1.3 (a list or 403 own), not to older ones", async () => {
  const pcs = [entry("smu", "df6", "", { phoneSent: false }), entry("tabgod", "df6", "8443", { phoneSent: false }),
    entry("smu", "df7", "", { phoneSent: false }), entry("smu", "df8", "", { phoneSent: false }), entry("smu", "df9")];
  const w = world({ pcs, lists: {
    "tabgod:df6": err("own", 403, { error: "own" }), "smu:df7": err("http", 404), "smu:df8": err("offline"),
  } });
  const r = await w.run();
  assert.deepEqual(w.phones.sort(), ["smu:df6", "tabgod:df6"]);
  assert.deepEqual(r.patches.filter(([, p]) => p.phoneSent).map(([k]) => k).sort(), ["smu:df6", "tabgod:df6"]);
  // a PUT that didn't get through is sent at the next sync
  const failing = world({ pcs: [entry("smu", "df6", "", { phoneSent: false })] });
  const r2 = await failing.run({ setPhone: async () => { throw err("offline"); } });
  assert.deepEqual(r2.patches, []);
});

test("a pairing answer without a token keeps nothing", async () => {
  const w = world({ pcs: [entry("smu", "df6")], lists: { "smu:df6": { apps: [item("smu", "df7")] } }, pairs: { [url("df7")]: {} } });
  const r = await w.run();
  assert.deepEqual([r.added, w.pcs.length], [[], 1]);
});

test("the notice names each app and PC, shortened past four", () => {
  assert.equal(net.addedText([]), "");
  assert.equal(net.addedText([{ app: "tabgod", name: "DF7" }]), "Added TabGod on DF7 from your PCs.");
  assert.equal(net.addedText([{ app: "tabgod", name: "DF7" }, { app: "smu", name: "DF6" }, { app: "anyphone", host: "df6" }]),
    "Added 3 apps from your PCs: TabGod on DF7, SMU on DF6 and AnyPhone on df6.");
  const six = ["a", "b", "c", "d", "e", "f"].map((n) => ({ app: "smu", name: n.toUpperCase() }));
  assert.equal(net.addedText(six), "Added 6 apps from your PCs: SMU on A, SMU on B, SMU on C and 3 more.");
});

// ---------- The alert key follows the PCs' shared key (1.3) ----------

const keyOf = (fill) => Buffer.from([4, ...new Array(64).fill(fill)]).toString("base64url");
const KEY_A = keyOf(1);
const KEY_B = keyOf(2);

// A browser that doesn't say which key its subscription was made with (options.applicationServerKey missing).
function quietReg({ failSubscribe = false } = {}) {
  const reg = { subscribed: 0, unsubscribed: 0, keys: [] };
  const make = (n) => ({ endpoint: `https://web.push.apple.com/s${n}`, options: {},
    async unsubscribe() {
      reg.unsubscribed++;
      reg.pushManager.current = null;
      return true;
    },
    toJSON() {
      return { endpoint: this.endpoint, keys: { p256dh: "p", auth: "a" } };
    } });
  reg.pushManager = {
    current: make(0),
    async getSubscription() {
      return this.current;
    },
    async subscribe(o) {
      if (failSubscribe) throw new Error("NotAllowedError");
      reg.subscribed++;
      reg.keys.push(Buffer.from(o.applicationServerKey).toString("base64url"));
      this.current = make(reg.subscribed);
      return this.current;
    },
  };
  return reg;
}

const pcsWith = (key, n = 2) => Array.from({ length: n }, (_, i) => ({ key: `smu:pc${i}`, app: "smu", pc: `pc${i}`,
  url: `https://pc${i}.tail1.ts.net`, vapid: key, pushEndpoint: "https://web.push.apple.com/s0" }));

test("the PCs' key moved: the old subscription goes, a new one is made with the new key and sent to every PC", async () => {
  const reg = quietReg();
  const sent = [];
  const setMe = async (pc, body) => sent.push([pc.key, body.push && body.push.endpoint, body.vapid_public_key]);
  const r = await push.keepAlertsOn({ permission: "granted", reg, pcs: pcsWith(KEY_B), setMe, subKey: KEY_A });
  assert.deepEqual([reg.unsubscribed, reg.subscribed, reg.keys], [1, 1, [KEY_B]]);
  assert.equal(r.key, KEY_B);
  assert.equal(r.error, "");
  assert.deepEqual(sent.sort(), [["smu:pc0", "https://web.push.apple.com/s1", KEY_B], ["smu:pc1", "https://web.push.apple.com/s1", KEY_B]]);
  assert.ok(!push.needsTurningOnAgain({ st: "on", subKey: KEY_B, pcs: pcsWith(KEY_B) }));
});

test("the same key (or none kept yet): the subscription stays", async () => {
  for (const subKey of [KEY_A, ""]) {
    const reg = quietReg();
    const r = await push.keepAlertsOn({ permission: "granted", reg, pcs: pcsWith(KEY_A), setMe: async () => ({}), subKey });
    assert.deepEqual([reg.unsubscribed, reg.subscribed, r.key, r.error], [0, 0, KEY_A, ""]);
  }
  assert.equal(push.subFits({ options: {} }, KEY_A, ""), true);
  assert.equal(push.subFits({ options: {} }, KEY_A, KEY_B), false);
  // the browser's own word wins over the kept key
  assert.equal(push.subFits({ options: { applicationServerKey: Buffer.from(KEY_A, "base64url") } }, KEY_A, KEY_B), true);
});

test("an iPhone won't subscribe outside a tap: alerts need turning on again, with a Turn on button", async () => {
  const reg = quietReg({ failSubscribe: true });
  const pcs = pcsWith(KEY_B);
  const r = await push.keepAlertsOn({ permission: "granted", reg, pcs, setMe: async () => ({}), subKey: KEY_A });
  assert.equal(r.error, "subscribe");
  assert.equal(r.sub, null);
  const st = push.alertsState({ supported: "ok", permission: "granted", sub: null, pcs });
  assert.equal(st, "off");
  assert.ok(push.needsTurningOnAgain({ st, subKey: KEY_A, pcs }));
  // not for a first subscription, nor when off for another reason with the same key, nor when blocked
  assert.ok(!push.needsTurningOnAgain({ st, subKey: "", pcs }));
  assert.ok(!push.needsTurningOnAgain({ st, subKey: KEY_B, pcs }));
  assert.ok(!push.needsTurningOnAgain({ st: "blocked", subKey: KEY_A, pcs }));
  assert.ok(!push.needsTurningOnAgain({ st, subKey: KEY_A, pcs: pcsWith("") }));
  // the tap subscribes with the new key inside the tap
  const tapped = quietReg();
  tapped.pushManager.current = null;
  const { subscribed } = push.startInTap({ N: { permission: "granted" }, reg: tapped, key: push.alertKey(pcs) });
  await subscribed;
  assert.deepEqual(tapped.keys, [KEY_B]);
});
