// How long the list takes to draw: "11 apps on 8 PCs" from opening the page until every card is drawn and every PC has
// answered once, in headless Edge, N runs each at normal and slowed CPU, with the median and the spread.
//
//   python letmeknow/dev/mock_pc.py --quiet --normal-priority --port 8766 --pc-offset 100 [--root <other checkout>]
//   node letmeknow/dev/perf.mjs --site=http://localhost:8766 --offset=100 --runs=10 --cpu=1,4 --label=main
//
// A copy of the site from an older commit is served with --root (git worktree add <folder> <commit>); each copy of the
// mock keeps its own PCs with --pc-offset, so two copies never share a port. Prints one JSON line per label.
import { launch, sleep } from "./driver.mjs";

const arg = (name, def = "") => (process.argv.find((a) => a.startsWith(`--${name}=`)) || "").slice(name.length + 3) || def;
const SITE = arg("site", "http://localhost:8766");
const OFFSET = Number(arg("offset", "100"));
const RUNS = Number(arg("runs", "10"));
const CPUS = arg("cpu", "1,4").split(",").map(Number);
const LABEL = arg("label", "run");
const PORTS = [8791, 8792, 8793, 8794, 8795, 8796, 8797, 8798, 8799, 8800, 8801].map((p) => p + OFFSET);

async function pair(port) {
  const { code } = await (await fetch(`http://localhost:${port}/dev/code`)).json();
  const r = await (await fetch(`http://localhost:${port}/v1/pair`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, device_name: "iPhone" }) })).json();
  return { key: `${r.app}:${r.pc.id}`, app: r.app, url: `http://localhost:${port}`, pc: r.pc.id, name: r.pc.name, token: r.token,
    deviceId: r.device_id, vapid: r.vapid_public_key || "", pushEndpoint: "", pairedAt: Date.now(), rotatedAt: Date.now() };
}

const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))];
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  return { n: s.length, median: q(0.5), min: s[0], p25: q(0.25), p75: q(0.75), max: s[s.length - 1],
    sd: Math.round(Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / s.length)) };
};

// Marks the page makes for itself from its first moment: when the first card shows, when all 8 PC cards are there,
// and when the summary says every PC has answered. Also the long tasks (over 50 ms) the main thread had.
const MARKS = `(() => {
  window.__m = {}; window.__lt = [];
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push(Math.round(e.duration)); }).observe({ type: "longtask", buffered: true }); } catch {}
  new MutationObserver(() => {
    const m = window.__m, now = Math.round(performance.now());
    const list = document.getElementById("list"), sum = document.getElementById("summary");
    const cards = list ? list.querySelectorAll(".pc").length : 0;
    if (cards && !m.firstCard) m.firstCard = now;
    if (cards >= 8 && !m.allCards) m.allCards = now;
    if (sum && /updated/.test(sum.textContent) && !m.updated) m.updated = now;
  }).observe(document, { subtree: true, childList: true, characterData: true });
})();`;

const d = await launch();
const out = { label: LABEL, site: SITE, runs: RUNS };
try {
  await d.device("393");
  await d.hooks({ standalone: true, pushOn: false });
  await d.permission("granted", new URL(SITE).origin);
  const pcs = [];
  for (const p of PORTS) pcs.push(await pair(p));
  const v1 = JSON.stringify({ v: 1, deviceName: "iPhone", theme: "dark", pcs });
  const hook = (await d.send("Page.addScriptToEvaluateOnNewDocument", { source: MARKS })).identifier;
  await d.send("Network.setCacheDisabled", { cacheDisabled: true });
  for (const cpu of CPUS) {
    const res = { firstCard: [], allCards: [], updated: [], longTasks: [], fcp: [] };
    for (let i = 0; i < RUNS + 1; i++) {
      await d.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      await d.go(`${SITE}manifest.webmanifest`, null, 50);
      await d.evaluate(`localStorage.clear(); localStorage.setItem("lmk.v1", ${JSON.stringify(v1)}); true`);
      await sleep(300);
      await d.send("Emulation.setCPUThrottlingRate", { rate: cpu });
      await d.go(SITE, `window.__m && !!window.__m.updated`, 100);
      const r = await d.evaluate(`({ m: window.__m, lt: window.__lt, fcp: Math.round(performance.getEntriesByType("paint").find((e) => e.name === "first-contentful-paint")?.startTime || 0) })`);
      if (i === 0) continue; // the first load warms the browser's own caches: not counted
      if (!r.m.updated) {
        console.error("run", i, "no update", JSON.stringify(r));
        continue;
      }
      res.firstCard.push(r.m.firstCard ?? r.m.updated);
      res.allCards.push(r.m.allCards ?? r.m.updated);
      res.updated.push(r.m.updated);
      res.longTasks.push(r.lt.reduce((a, b) => a + b, 0));
      res.fcp.push(r.fcp);
    }
    await d.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    out[`cpu${cpu}x`] = Object.fromEntries(Object.entries(res).map(([k, v]) => [k, { ...stats(v), all: v }]));
  }
  await d.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: hook });
} finally {
  await d.close();
}
console.log(JSON.stringify(out));
