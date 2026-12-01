// Walks every screen and state of the app (dev/states.mjs) in headless Edge, lists every control on each, presses each
// one and compares what happened with dev/controls.expected.json: which screen or step is showing, the messages, the
// calls the PCs got (method, path, body), any confirm box, and page errors. A control that stops doing what it did, a new
// control with no entry, and an entry whose control is gone all fail.
//
//   python letmeknow/dev/mock_pc.py --quiet      (in another terminal)
//   node letmeknow/dev/controls.mjs              check against the table
//   node letmeknow/dev/controls.mjs --update     rewrite the table from what happens now (read the diff before keeping it)
//   node letmeknow/dev/controls.mjs --inventory  only list the controls of every state
//   options: --only=<part of a state id>  --sizes=393,820,1440  --out=<folder for inventory.json and report.json>
//            --same   check every size against the entries of the 393 px run (a size must do what 393 does)
//            --quick  only clicks, typing and links (no Enter, Space, Escape, back, pull or second confirm answer)
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, sleep } from "./driver.mjs";
import { sameOutcome } from "./outcome.mjs";
import { STATES, ALL, KINDS, mock, setup } from "./states.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const TABLE = join(HERE, "controls.expected.json");
const arg = (name, def = "") => (process.argv.find((a) => a.startsWith(`--${name}=`)) || "").slice(name.length + 3) || def;
const flag = (name) => process.argv.includes(`--${name}`);
const ONLY = arg("only").split(",").filter(Boolean);
const SIZES = arg("sizes", "393").split(",");
const SAME = flag("same"), QUICK = flag("quick");
const OUT = arg("out", join(tmpdir(), "lmk-controls"));
mkdirSync(OUT, { recursive: true });

// What gets typed into each text field (the field's id), and the text for any other.
const TYPED = { "f-address": "office.tail1234.ts.net", "f-code": "k7q29xmp", "device-name": "Renamed phone" };

// ----- page side: every control that is showing, found by what it is (tag, role, tab stop, pointer cursor)
const ENUM = `(() => {
  const SEL = 'button, a[href], a[data-link], input, select, textarea, summary, [role="button"], [tabindex]:not([tabindex="-1"])';
  const visible = (n) => {
    const r = n.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    for (let p = n; p && p !== document.documentElement; p = p.parentElement) {
      if (p.hidden) return false;
      const cs = getComputedStyle(p);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
    }
    return true;
  };
  const picked = [...document.querySelectorAll(SEL)].filter(visible);
  const pointer = [...document.querySelectorAll("body *")].filter((n) => visible(n) && getComputedStyle(n).cursor === "pointer"
    && !picked.some((a) => a === n || a.contains(n) || n.contains(a)));
  const text = (s) => (s || "").replace(/\\s+/g, " ").trim();
  const ctx = (n) => {
    const dev = n.closest(".devs .row");
    if (dev) return " @device " + text(dev.querySelector("span")?.firstChild?.textContent);
    const row = n.closest(".pc-row");
    if (row) return " @" + text(row.querySelector(".sub")?.textContent);
    const card = n.closest(".pc");
    if (card) return " in " + text(card.querySelector(".pc-name")?.textContent);
    return "";
  };
  const seen = new Map();
  return [...picked, ...pointer].map((n) => {
    const tag = n.tagName.toLowerCase();
    const kind = tag === "button" ? "button" : tag === "a" ? "link" : ["input", "select", "textarea"].includes(tag) ? "field" : "row";
    const label = kind === "field" ? text(n.labels?.[0]?.firstChild?.textContent || n.getAttribute("aria-label") || n.placeholder || n.id)
      : text(n.getAttribute("aria-label") || n.textContent).slice(0, 140);
    const mark = [n.id && "#" + n.id, n.dataset.answer && "[answer=" + n.dataset.answer + "]", n.dataset.themePick && "[theme=" + n.dataset.themePick + "]",
      n.hasAttribute("data-close") && "[data-close]", n.hasAttribute("data-add") && "[data-add]"].filter(Boolean).join("");
    let desc = kind + mark + ": " + label + ctx(n);
    const k = (seen.get(desc) || 0) + 1;
    seen.set(desc, k);
    if (k > 1) desc += " (" + k + ")";
    const r = n.getBoundingClientRect();
    return { n, info: { desc, kind, w: Math.round(r.width), h: Math.round(r.height), href: n.getAttribute("href") || "", target: n.getAttribute("target") || "",
      rel: n.getAttribute("rel") || "", disabled: !!n.disabled } };
  });
})()`;
const LIST = `${ENUM}.map((x) => x.info)`;
const NODE = (desc) => `(${ENUM}).find((x) => x.info.desc === ${JSON.stringify(desc)})?.n`;

// The text a person can see now, one entry per line, digits turned into # (countdowns tick).
const SEEN = `(() => {
  const v = [...document.querySelectorAll(".view")].find((n) => !n.hidden);
  const lines = new Set();
  for (const l of (v ? v.innerText : "").split("\\n")) { const t = l.replace(/\\d+/g, "#").replace(/\\s+/g, " ").trim(); if (t) lines.add(t.slice(0, 200)); }
  const views = [...document.querySelectorAll(".view")].filter((n) => !n.hidden).map((n) => n.id);
  const steps = ["scan-step", "type-form", "confirm-step", "done-step"].filter((id) => !document.getElementById(id).hidden && views.includes("add"));
  const vis = (sel) => [...document.querySelectorAll(sel)].filter((n) => n.getClientRects().length && !n.closest("[hidden]"));
  const say = (n) => n.innerText.replace(/\\d+/g, "#").replace(/\\s+/g, " ").trim().slice(0, 300);
  const title = v ? [v.querySelector("h1, h2")?.textContent, v.querySelector(".detail-task")?.textContent].filter(Boolean).map((s) => s.replace(/\\s+/g, " ").trim().slice(0, 100)).join(" / ") : "";
  const msgs = vis("#add-msg, .answer-result, .alert-error, #done-title, #done-text, #done-alerts .msg, #scan-note, #type-note, #push-state, #push-foot, #push-key, #test-btn, #push-btn, #update, .devs, #confirm-who, #confirm-btn, #pair-btn, #pc-list .pc-row, #alert-step h2, .app-hint")
    .map(say).filter(Boolean);
  const fields = Object.fromEntries([...document.querySelectorAll("input")].filter((n) => n.getClientRects().length).map((n) => [n.id, n.value]));
  return { views, steps, title, msgs: [...new Set(msgs)], fields, theme: document.documentElement.dataset.theme,
    pressed: [...document.querySelectorAll("[aria-pressed]")].map((n) => n.textContent.trim() + "=" + n.getAttribute("aria-pressed")).join(" "),
    lines: [...lines] };
})()`;

// ----- the calls the PCs got
let names = {};
async function loadNames() {
  for (const port of [...ALL, ...KINDS]) {
    try {
      names[port] = JSON.parse((await mock(port, "/dev/code")).qr).name;
    } catch {
      names[port] = String(port);
    }
  }
}
const MASK = (body) => JSON.stringify(body, (k, v) => (k === "code" ? "<code>" : k === "question" ? "<question>" : k === "vapid_public_key" ? "<alert key>"
  : k === "phone" ? "<phone id>" : v));
async function calls() {
  const all = (await mock(8791, "/dev/log")).calls;
  const status = all.filter((c) => c.method === "GET" && c.path === "/v1/status").length;
  // Sorted: calls made together arrive in any order.
  const rest = all.filter((c) => !(c.method === "GET" && c.path === "/v1/status")).map((c) =>
    `${c.method} ${names[c.port] || c.port} ${c.path}${c.body ? " " + MASK(c.body) : ""} -> ${c.status}`).sort();
  return { status, rest };
}
const clearCalls = () => mock(8791, "/dev/log?clear=1");

// ----- one press
async function settle(d) {
  const t0 = Date.now();
  let last = -1, same = 0;
  while (Date.now() - t0 < 9000) {
    const n = (await mock(8791, "/dev/log")).calls.length;
    same = n === last ? same + 1 : 0;
    last = n;
    if (same >= 3 && Date.now() - t0 > 700) break;
    await sleep(220);
  }
  await d.settled();
}

async function press(d, st, w, desc, info, action) {
  const T = (s) => process.env.LMK_TRACE && console.log("   .", s, desc.slice(0, 30), action);
  T("start");
  await d.evaluate(`window.__mark = 1; true`);
  T("pre-settle");
  await settle(d); // calls the app still makes from opening (alerts, devices) are not this control's
  const before = await d.evaluate(SEEN);
  await clearCalls();
  d.errors.length = 0;
  d.dialogs.length = 0;
  let hit = { ok: true };
  if (action.startsWith("click")) {
    hit = await d.click(NODE(desc), { expr: true });
    if (hit.missing) return { error: "control not found" };
  } else if (action === "Enter" || action === "Space") {
    await d.evaluate(`${NODE(desc)}.focus()`);
    await d.key(action === "Space" ? " " : "Enter");
  } else if (action === "type") {
    const id = (await d.evaluate(`${NODE(desc)}.id`)) || "";
    await d.evaluate(`{ const n = ${NODE(desc)}; n.scrollIntoView({ block: "center" }); n.focus(); n.select(); }`);
    await d.typeText(TYPED[id] || "abc");
    await d.key("Tab");
  } else if (action === "clear") {
    await d.evaluate(`{ const n = ${NODE(desc)}; n.scrollIntoView({ block: "center" }); n.focus(); n.select(); }`);
    await d.key("Backspace");
    await d.key("Tab");
  } else if (action === "key Escape") {
    await d.key("Escape");
  } else if (action === "browser back") {
    await d.evaluate(`history.back(); true`);
  } else if (action === "pull down") {
    T("drag");
    await d.drag(200, 120, 420);
    T("dragged");
  } else if (action === "open from a link") {
    // external links open in another window: the address and how it opens are what is checked
    return { href: info.href, target: info.target, rel: info.rel };
  }
  await settle(d);
  let alive = true;
  try {
    alive = await Promise.race([d.evaluate(`new Promise((r) => setTimeout(() => r(true), 0))`), sleep(5000).then(() => false)]);
  } catch {
    alive = false;
  }
  const reloaded = !(await d.evaluate(`window.__mark === 1`).catch(() => false));
  const after = await d.evaluate(SEEN).catch(() => before);
  const c = await calls();
  const same = before.views.join() === after.views.join() && before.steps.join() === after.steps.join();
  // Times that tick ("updated 3 s ago", "scanned just now") are not outcomes.
  const clock = (l) => /(ago|just now|updated|scanned|checking)/.test(l);
  const appears = same ? after.lines.filter((l) => !before.lines.includes(l) && !clock(l)).slice(0, 12) : [];
  const gone = same ? before.lines.filter((l) => !after.lines.includes(l) && !clock(l)).slice(0, 12) : [];
  const out = { views: after.views.join(), steps: after.steps.join(), title: after.title, msgs: after.msgs, calls: c.rest, status: c.status };
  if (same && appears.length) out.appears = appears;
  if (same && gone.length) out.gone = gone;
  if (before.theme !== after.theme) out.theme = after.theme;
  if (before.pressed !== after.pressed) out.pressed = after.pressed;
  if (JSON.stringify(before.fields) !== JSON.stringify(after.fields)) out.fields = after.fields;
  if (d.dialogs.length) out.dialogs = d.dialogs.map((x) => `${x.type}: ${x.message}`);
  if (reloaded) out.reloaded = true;
  if (!alive) out.frozen = true;
  if (!hit.ok) out.notHittable = `covered by ${hit.top}`;
  if (d.errors.length) out.errors = [...d.errors];
  return out;
}

// What to do to each kind of control. Pseudo-controls (keys, the browser's back, a pull) are listed per screen.
function actionsFor(info, views) {
  const a = [];
  if (info.kind === "link" && info.target === "_blank") a.push("open from a link");
  else if (info.kind === "field") a.push("type", "clear");
  else {
    a.push("click");
    if (info.kind === "row" && !QUICK) a.push("Enter", "Space");
  }
  return a;
}
function pseudo(views, hasPcs) {
  const p = [];
  if (QUICK) return p;
  if (!views.includes("home")) p.push({ desc: "(key) Escape", action: "key Escape" }, { desc: "(browser) Back", action: "browser back" });
  else if (hasPcs) p.push({ desc: "(gesture) pull down to refresh", action: "pull down" });
  return p;
}

// ----- run
const table = existsSync(TABLE) ? JSON.parse(readFileSync(TABLE, "utf8")) : { entries: {} };
const next = {};
const report = { states: 0, controls: 0, pressed: 0, passed: 0, failures: [], noEntry: [], inventory: {}, small: [] };
const keyOf = (size, st, desc, action) => `${size === "393" || SAME ? "" : size + " | "}${st.id} | ${desc} | ${action}`;

await loadNames();
const d = await launch();
console.log("edge pid", d.pid);
try {
  for (const size of SIZES) {
    for (const st of STATES) {
      if (ONLY.length && !ONLY.some((o) => st.id.includes(o))) continue;
      // The state's own size where it has one (a desktop-only state stays at desktop); the others at this size.
      const s = st.size === "and393" || st.id.includes("none-in-browser") ? st.size : size;
      let w = await setup(d, st, s);
      const list = await d.evaluate(LIST);
      const views = await d.evaluate(`[...document.querySelectorAll(".view")].filter((v) => !v.hidden).map((v) => v.id)`);
      report.states++;
      report.inventory[`${size}|${st.id}`] = { views, controls: list.map((c) => `${c.desc} [${c.w}x${c.h}]`) };
      for (const c of list) if ((c.w < 44 || c.h < 44) && c.kind !== "field") report.small.push(`${size} ${st.id}: ${c.desc} ${c.w}x${c.h}`);
      const todo = [];
      for (const c of list) for (const action of actionsFor(c, views)) todo.push({ desc: c.desc, info: c, action });
      for (const p of pseudo(views, st.ports.length > 0)) todo.push({ desc: p.desc, info: { kind: "pseudo" }, action: p.action });
      report.controls += list.length;
      if (flag("inventory")) continue;
      let first = true;
      for (const t of todo) {
        // Each press starts from the state made afresh (the first one already is).
        if (!first) w = await setup(d, st, s);
        first = false;
        let out = await press(d, st, w, t.desc, t.info, t.action);
        // A control that asks first (a confirm box) is pressed again with "Cancel".
        if (out.dialogs && t.action === "click" && !QUICK) {
          const key = keyOf(size, st, t.desc, "click");
          next[key] = out;
          report.pressed++;
          check(key, out);
          w = await setup(d, st, s);
          d.dialogPolicy = "dismiss";
          out = await press(d, st, w, t.desc, t.info, t.action);
          d.dialogPolicy = "accept";
          const key2 = keyOf(size, st, t.desc, "click (confirm cancelled)");
          next[key2] = out;
          report.pressed++;
          check(key2, out);
          continue;
        }
        const key = keyOf(size, st, t.desc, t.action);
        next[key] = out;
        report.pressed++;
        check(key, out);
      }
      console.log(`${size} ${st.id}: ${list.length} controls, ${todo.length} presses`);
    }
  }
} finally {
  await d.close();
}

function check(key, out) {
  if (flag("show")) console.log("PRESSED:", key, "\n    ", JSON.stringify(out));
  const want = table.entries[key];
  const bad = out.errors || out.frozen || out.notHittable || out.error;
  if (!want) {
    report.noEntry.push(key);
    return;
  }
  if (!sameOutcome(want, out) || bad) report.failures.push({ key, want, got: out });
  else report.passed++;
}

writeFileSync(join(OUT, "inventory.json"), JSON.stringify(report.inventory, null, 1));
if (flag("inventory")) {
  console.log(`states ${report.states}, controls ${report.controls}`);
  process.exit(0);
}
writeFileSync(join(OUT, "report.json"), JSON.stringify(report, null, 1));
if (flag("update")) {
  const merged = ONLY.length ? { ...table.entries, ...next } : next;
  const sorted = Object.fromEntries(Object.entries(merged).sort(([x], [y]) => (x < y ? -1 : 1)));
  writeFileSync(TABLE, JSON.stringify({ about: "What each control does, from dev/controls.mjs --update (reviewed). Key: [size | ]state | control | action.", entries: sorted }, null, 1) + "\n");
  console.log(`table written: ${Object.keys(sorted).length} entries`);
} else {
  const stale = ONLY.length || QUICK || SAME ? [] : Object.keys(table.entries).filter((k) => !(k in next));
  console.log(`states ${report.states}, controls ${report.controls}, presses ${report.pressed}, matched ${report.passed}`);
  for (const f of report.failures) console.log("DIFFERENT:", f.key, "\n  want", JSON.stringify(f.want), "\n  got ", JSON.stringify(f.got));
  for (const k of report.noEntry) console.log("NO ENTRY:", k);
  for (const k of stale) console.log("STALE ENTRY:", k);
  process.exitCode = report.failures.length || report.noEntry.length || stale.length ? 1 : 0;
}
