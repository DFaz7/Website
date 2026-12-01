// Screenshots of the app against dev/mock_pc.py, in headless Edge: iPhone and iPad sizes, dark and light theme.
//   python letmeknow/dev/mock_pc.py          (in another terminal)
//   node letmeknow/dev/screens.mjs <out dir>
// Also checks the service worker installs and caches the app shell. The Edge profile is a temp folder, removed after.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { constants, setPriority, tmpdir } from "node:os";
import { join } from "node:path";

// Below normal priority, and Edge started from here inherits it: screenshots never slow real work down.
try {
  setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
} catch {
  // not allowed here: run at normal priority
}

const EDGE = process.env.EDGE || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
// The site's address; LMK_SITE when mock_pc.py runs with another --port.
const SITE = process.env.LMK_SITE || "http://localhost:8765/letmeknow/";
// LMK_HOSTIP: the loopback address of a mock started with --host (another app may hold a port on 127.0.0.1); the
// browser maps localhost to it, so the app's addresses stay http://localhost:<port>.
const HOST = process.env.LMK_HOSTIP || "localhost";
const PCS = [8791, 8792, 8793, 8794, 8795, 8796, 8797, 8798];
const PORT = 9333;
const out = process.argv[2] || "lmk_shots";
mkdirSync(out, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), "lmk-edge-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const IPAD_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";

const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`, "--no-first-run",
  ...(process.env.LMK_HOSTIP ? [`--host-resolver-rules=MAP localhost ${process.env.LMK_HOSTIP}`] : []), "about:blank"], { stdio: "ignore" });

let ws, id = 0;
const waiting = new Map();
function send(method, params = {}) {
  const n = ++id;
  ws.send(JSON.stringify({ id: n, method, params }));
  return new Promise((resolve, reject) => waiting.set(n, { resolve, reject }));
}
async function evaluate(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || "evaluate failed");
  return r.result.value;
}
async function go(url) {
  await send("Page.navigate", { url });
  await sleep(2500);
}

async function connect() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((t) => t.type === "page");
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      // Edge still starting
    }
    await sleep(250);
  }
  throw new Error("Edge did not start");
}

// The app's own theme setting (Settings, Look): dark unless light is picked.
async function setTheme(theme) {
  await evaluate(`(() => {
    const s = JSON.parse(localStorage.getItem("lmk.v1") || '{"v":1,"pcs":[]}');
    s.theme = ${JSON.stringify(theme)};
    localStorage.setItem("lmk.v1", JSON.stringify(s));
  })()`);
}

// full: the whole page, not just what fits on the screen.
async function view(name, w, h, ua, theme, script = "", full = false) {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: true });
  await send("Emulation.setUserAgentOverride", { userAgent: ua });
  await go(SITE);
  await setTheme(theme);
  await go(SITE);
  if (script) {
    await evaluate(script);
    await sleep(800);
  }
  let opts = { format: "png" };
  if (full) {
    const height = await evaluate("Math.max(document.documentElement.scrollHeight, innerHeight)");
    opts = { ...opts, captureBeyondViewport: true, clip: { x: 0, y: 0, width: w, height, scale: 1 } };
  }
  const shot = await send("Page.captureScreenshot", opts);
  writeFileSync(join(out, `${name}.png`), Buffer.from(shot.data, "base64"));
  console.log("saved", name);
}

// QueFix in every look mock_pc.py has (LMK_SCENES=quefix): Office PC's QueFix row on the home screen, its list, and the
// list scrolled to the bottom, at three phone sizes in both themes. LMK_QF picks some looks, LMK_QF_SIZES some sizes.
const QF_PC = 8792; // Office PC's TabGod
const QF_LOOKS = (process.env.LMK_QF || "in-order-60,out-1,out-many,near,unsure,bars,one,cap,long-names,manual-old,live,stale,off").split(",");
const QF_SIZES = { "375": [375, 812], "320": [320, 568], "430": [430, 932] };
const devGet = async (port, path) => (await fetch(`http://${HOST}:${port}${path}`)).json();
const zbookRow = `[...document.querySelectorAll("#list .pc")].find((c) => c.querySelector(".pc-name").textContent === "Office PC")
  ?.querySelector(".quefix-row")`;
// One QueFix photo: the theme is set before the one page load (the site is already open), then `steps` runs.
async function qshot(name, w, h, theme, steps) {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: true });
  await send("Emulation.setUserAgentOverride", { userAgent: IPHONE_UA });
  await setTheme(theme);
  await go(SITE);
  await steps();
  await sleep(600);
  const shot = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(out, `${name}.png`), Buffer.from(shot.data, "base64"));
  console.log("saved", name);
}
async function quefixScenes() {
  const sizes = (process.env.LMK_QF_SIZES || "375,320,430").split(",");
  const toRow = () => evaluate(`${zbookRow}?.scrollIntoView({ block: "center" })`);
  const open = () => evaluate(`${zbookRow}?.click()`);
  for (const look of QF_LOOKS) {
    // "stale": a live list from a PC that stopped answering; "off": the list was open when QueFix went away.
    await devGet(QF_PC, `/dev/quefix?scene=${look === "stale" || look === "off" ? "live" : look}`);
    await devGet(QF_PC, "/dev/down?on=0");
    for (const size of sizes) {
      const [w, h] = QF_SIZES[size];
      for (const theme of ["dark", "light"]) {
        const tag = `qf-${look}-${size}-${theme}`;
        if (look === "stale") {
          // seen once (kept by the app), then the PC goes quiet: the load's own fetch fails and both turn grey
          await devGet(QF_PC, "/dev/down?on=1");
          await qshot(`${tag}-row`, w, h, theme, async () => { await sleep(2500); await toRow(); });
          await qshot(`${tag}-list`, w, h, theme, async () => { await sleep(2500); await open(); });
          await devGet(QF_PC, "/dev/down?on=0");
          continue;
        }
        if (look === "off") {
          await qshot(`${tag}-list`, w, h, theme, async () => {
            await open();
            await devGet(QF_PC, "/dev/quefix?scene=");
            await sleep(11000); // the next 10 s refresh finds no quefix
          });
          await devGet(QF_PC, "/dev/quefix?scene=live");
          continue;
        }
        await qshot(`${tag}-row`, w, h, theme, toRow);
        await qshot(`${tag}-list`, w, h, theme, open);
        if (["in-order-60", "cap", "long-names", "unsure"].includes(look) && size === "375") {
          await qshot(`${tag}-end`, w, h, theme, async () => {
            await open();
            await sleep(400);
            await sleep(800); // the slide-in has finished, so the page is its full height
            const last = await evaluate(`(() => {
              const n = document.getElementById("detail-body").lastElementChild;
              scrollTo(0, document.documentElement.scrollHeight);
              return [n?.className, n?.textContent.slice(-40), scrollY, document.documentElement.scrollHeight, innerHeight].join(" | ");
            })()`);
            console.log("end of list:", last);
          });
        }
      }
    }
  }
}

try {
  ws = new WebSocket(await connect());
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result);
    }
  });
  await send("Page.enable");
  await send("Runtime.enable");

  // An iPhone Safari tab: the Add to Home Screen step for alerts, and the empty list.
  await view("iphone-empty-dark", 390, 844, IPHONE_UA, "dark");

  // Pair the test PCs through the app's own typed-code form.
  for (const port of PCS) {
    const { code } = await (await fetch(`http://${HOST}:${port}/dev/code`)).json();
    const msg = await evaluate(`(async () => {
      document.getElementById("open-add").click();
      await new Promise((r) => setTimeout(r, 400));
      document.getElementById("show-type").click();
      document.getElementById("f-address").value = "http://localhost:${port}";
      document.getElementById("f-code").value = ${JSON.stringify(code)};
      document.getElementById("type-form").requestSubmit();
      await new Promise((r) => setTimeout(r, 2000));
      const done = !document.getElementById("done-step").hidden;
      const text = done ? document.getElementById("done-title").textContent : document.getElementById("add-msg").textContent;
      if (done) document.getElementById("done-btn").click();
      return text;
    })()`);
    console.log(`pair :${port}:`, msg);
  }

  const sw = await evaluate(`(async () => {
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 5000))]);
    const keys = await caches.keys();
    const n = keys.length ? (await (await caches.open(keys[0])).keys()).length : 0;
    return { active: !!(reg && reg.active), caches: keys, entries: n };
  })()`);
  console.log("service worker:", JSON.stringify(sw));

  await sleep(1500);
  const cards = await evaluate(`[...document.querySelectorAll("#list .pc")].map((c) =>
    c.querySelector(".pc-name").textContent + " [" + c.querySelector(".pc-head .pill").textContent + "] " +
    [...c.querySelectorAll(".app-sec")].map((s) => s.querySelector(".app-badge").textContent + ": " +
      ([...s.querySelectorAll("[data-row]")].map((r) => r.querySelector(".task-name").textContent + " " +
        r.querySelector("[data-left]").textContent).join(", ") || (s.querySelector(".app-note")?.textContent || ""))).join(" | "))`);
  console.log("cards:\n  " + cards.join("\n  "));

  const settings = `document.getElementById("open-settings").click()`;
  // The detail view of the task row whose PC and task match.
  const detail = (device, task) => `[...document.querySelectorAll("#list .pc")].find((c) =>
    c.querySelector(".pc-name").textContent === ${JSON.stringify(device)}).querySelectorAll("[data-row]").forEach((r) => {
      if (r.querySelector(".task-name").textContent === ${JSON.stringify(task)}) r.click();
    })`;
  const scenes = (process.env.LMK_SCENES || "list,detail").split(",");
  if (scenes.includes("list")) {
    for (const theme of ["dark", "light"]) {
      await view(`iphone-home-${theme}`, 390, 844, IPHONE_UA, theme);
      await view(`iphone-full-${theme}`, 390, 844, IPHONE_UA, theme, "", true);
      await view(`ipad-full-${theme}`, 820, 1180, IPAD_UA, theme, "", true);
    }
    await view("iphone-se-home-dark", 320, 568, IPHONE_UA, "dark");
    await view("iphone-settings-dark", 390, 844, IPHONE_UA, "dark", settings, true);
  }
  if (scenes.includes("detail")) {
    for (const theme of ["dark", "light"]) {
      await view(`iphone-detail-attention-${theme}`, 390, 844, IPHONE_UA, theme, detail("Office PC", "Gym list"), true);
    }
    await view("iphone-detail-tabgod-dark", 390, 844, IPHONE_UA, "dark", detail("Spare room PC", "Profiles batch C"), true);
    // Back: the button (through history), then the browser's own back, both return to the list.
    const back = await evaluate(`(async () => {
      const wait = () => new Promise((r) => setTimeout(r, 300));
      const home = () => !document.getElementById("home").hidden && document.getElementById("detail").hidden;
      const out = [home()];
      document.getElementById("detail-back").click(); await wait(); out.push(home());
      document.querySelector("#list [data-row]").click(); await wait(); out.push(home());
      history.back(); await wait(); out.push(home());
      document.querySelector("#list [data-row]").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })); await wait();
      out.push(home());
      return out;
    })()`);
    console.log("back checks (want false,true,false,true,false):", back.join(","));
  }
  if (scenes.includes("quefix")) await quefixScenes();
} finally {
  try {
    ws?.close();
  } catch {
    // already closed
  }
  edge.kill();
  await sleep(1500);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
