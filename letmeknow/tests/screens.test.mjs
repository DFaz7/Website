// node --test letmeknow/tests/screens.test.mjs
// The screens' rules from a capture review: the detail view names the PC once and puts Skip this person last, one
// label for adding a PC, the Done step closes itself, 44 px targets, and the wide layout packs its cards.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { answerView } from "../lib/answer.mjs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("detail: I'll do it first, Retry, then Skip this person last, whatever order the PC sent", () => {
  const q = { id: "q_3f9a1c2b7d4e", answers: ["skip", "do_it", "retry"] };
  assert.deepEqual(answerView(q, null).buttons.map((b) => b.answer), ["do_it", "retry", "skip"]);
  assert.deepEqual(answerView({ ...q, answers: ["retry", "skip"] }, null).buttons.map((b) => b.label), ["Retry", "Skip this person"]);
});

test("detail: the PC's name shows once, in the top bar", () => {
  const js = read("../app.js");
  const body = /function renderDetail\(\) \{([\s\S]*?)\n\}/.exec(js)[1];
  assert.ok(!body.includes('"detail-device"'), "no second name in the task card");
  assert.match(js, /\$\("detail-title"\)\.textContent = pc \? pcName\(pc\)/);
});

test("one label for one action: Add a PC everywhere, never Add an app", () => {
  for (const f of ["../index.html", "../app.js"]) {
    assert.ok(!/Add an app/.test(read(f)), `${f} says Add an app`);
  }
  assert.match(read("../index.html"), /aria-label="Add a PC"/);
  assert.match(read("../index.html"), /<h2 id="add-title">Add a PC<\/h2>/);
});

test("after pairing the Done step closes itself after about 2 s; the confirm step before pairing stays", () => {
  const js = read("../app.js");
  assert.match(js, /const DONE_CLOSE_MS = 2000;/);
  assert.match(js, /if \(!out\.length \|\| \(alertsNow === "on" && !otherKey\)\) closeDoneSoon\(\);/);
  assert.match(js, /\$\("done-step"\)\.addEventListener\("pointerdown", keepDone\)/);
  assert.match(js, /addStep\("confirm-step"\)/);
});

test("every small button is at least 44 px tall: small buttons, the theme switch", () => {
  const css = read("../app.css");
  assert.match(css, /\.btn\.small \{ min-height: 44px;/);
  assert.match(css, /\.seg button \{[^}]*min-height: 44px;/);
  for (const rule of css.match(/^[^\n{]*(?:\.btn|button|\.link)[^\n{]*\{[^}]*\}/gm) || []) {
    const h = /min-height: (\d+)px/.exec(rule);
    assert.ok(!h || Number(h[1]) >= 44, `under 44 px: ${rule.slice(0, 60)}`);
  }
});

test("It Wasn't Me is shown by its name; IWM stays only as the protocol's kind", async () => {
  const { KIND_TITLES, whatToDo } = await import("../lib/status.mjs");
  assert.equal(KIND_TITLES.iwm, "It Wasn't Me needs you");
  assert.match(whatToDo("smu", { needsYou: true, reason: "IWM lost the page", detail: null }, "Office PC"), /^Fix it in It Wasn't Me on Office PC/);
  for (const f of ["../app.js", "../index.html", "../sw.js", "../manifest.webmanifest"]) {
    assert.ok(!/\bIWM\b/.test(read(f)), `${f} shows IWM`);
  }
});

test("the public docs use neutral examples, no private PC names or user folders", () => {
  for (const f of ["../PROTOCOL.md", "../DESIGN.md"]) {
    const s = read(f);
    for (const bad of [/ZBook/i, /\bMini [12]\b/, /C:\\Users\\/, /the owner's PCs/]) assert.ok(!bad.test(s), `${f}: ${bad}`);
  }
  // Tailnet names in the docs, the network code and its tests are the neutral examples only
  for (const f of ["../PROTOCOL.md", "../DESIGN.md", "../lib/network.mjs", "./network.test.mjs"]) {
    const s = read(f);
    for (const bad of [/\btail(?!1234\.|0000ff\.|1\.)[0-9a-z]+\.ts\.net/i, /\bDF\d\b/i]) assert.ok(!bad.test(s), `${f}: ${bad}`);
  }
});

test("wide screens: two columns from 760 px, packed by the shorter column; three lines for a long task from 430 px", () => {
  const css = read("../app.css");
  assert.match(css, /@media \(min-width: 760px\) \{\n {2}\.view\.home \{ max-width: 1040px; \}/);
  assert.match(css, /\.list-col \{ display: grid;/);
  assert.match(css, /@media \(min-width: 430px\) \{\n {2}\.task-name \{ -webkit-line-clamp: 3; \}/);
  const js = read("../app.js");
  assert.match(js, /const wide = matchMedia\("\(min-width: 760px\)"\)/);
  assert.match(js, /if \(ha <= hb\) \{/);
});

test("no plain text link in the page: every link is a button, so every tap target is 44 px", () => {
  const html = read("../index.html");
  for (const m of html.matchAll(/<a\b[^>]*>/g)) {
    assert.ok(/class="[^"]*\bbtn\b|class="setup-help"/.test(m[0]), `a link that is not a button: ${m[0]}`);
  }
  assert.match(html, /<a class="btn small ghost" data-link="dns"/);
});

test("a long PC name wraps instead of being cut: up to three lines on the card and in the detail view's top bar", () => {
  const css = read("../app.css");
  const card = /\.pc-name \{[^}]*\}/.exec(css)[0];
  assert.match(card, /-webkit-line-clamp: 3/);
  assert.ok(!/white-space: nowrap/.test(card), "the card's PC name may wrap");
  const bar = /#detail \.bar-mid h2 \{[^}]*\}/.exec(css)[0];
  assert.match(bar, /-webkit-line-clamp: 3/);
  assert.match(bar, /white-space: normal/);
});

test("the update bar floats over the bottom: the page leaves room for it", () => {
  assert.match(read("../app.css"), /body:has\(\.update:not\(\[hidden\]\)\) \{ padding-bottom: /);
});

test("the devices list says a refused token is not a PC that can't be reached", () => {
  const js = read("../app.js");
  assert.match(js, /e\.kind === "token"[\s\S]{0,160}no longer knows this device/);
});

test("text wraps without one word alone on a line: pretty for text, balanced for titles", () => {
  const css = read("../app.css");
  assert.match(css, /text-wrap: pretty/);
  assert.match(css, /h1, \.bar h2[^{]*\{ text-wrap: balance; \}/);
});

test("wide screens: one card sits centred at a readable width, an odd last card goes under both columns, the first-run card is as wide as the header", () => {
  const css = read("../app.css"), js = read("../app.js");
  assert.match(css, /\.list > \.pc\.solo, \.list > \.pc\.span-all \{ grid-column: 1 \/ -1; justify-self: center; \}/);
  assert.match(css, /\.pc\.span-all \{ width: calc\(\(100% - var\(--gap\)\) \/ 2\); \}/);
  assert.match(css, /\.view\.home\.solo \.top, \.view\.home\.solo \.alert-slot/);
  assert.match(css, /\.list > \.empty \{ width: 100%; \}/);
  assert.match(js, /cards\.length % 2 \? cards\.pop\(\) : null/);
  assert.match(js, /cards\.length === 1\) cards\[0\]\.classList\.add\("solo"\)/);
});

test("at 320 px the alert-key note of a paired app takes its own line, the buttons go under it", () => {
  const css = read("../app.css");
  const small = /@media \(max-width: 359px\) \{[\s\S]*?\n\}/.exec(css)[0];
  assert.match(small, /\.pc-row \.row-text \{ flex-basis: 100%; \}/);
});

test("the devices under a PC use the same icon box as the PC's own line", () => {
  assert.match(read("../app.js"), /el\("span", "pc-icon"\); \/\/ the same box[\s\S]{0,120}svg\(PHONE_GLYPH\)/);
});
