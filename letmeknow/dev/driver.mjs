// A headless Edge driven over the DevTools protocol, for controls.mjs and shots.mjs: no visible window, no real mouse
// or keyboard. Edge gets its own temporary profile (removed by close()) and a debugging port it picks itself.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const EDGE = process.env.EDGE || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
export const ORIGIN = process.env.LMK_ORIGIN || "http://localhost:8765";
export const SITE = `${ORIGIN}/letmeknow/`;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const IPAD_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const ANDROID_UA = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36";
const DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0";

// name -> [width, height, kind, safe-area insets top/bottom/left/right]
export const SIZES = {
  "320": [320, 568, "iphone", [20, 0, 0, 0]],
  "375": [375, 667, "iphone", [20, 0, 0, 0]],
  "393": [393, 852, "iphone", [59, 34, 0, 0]],
  "430": [430, 932, "iphone", [59, 34, 0, 0]],
  "820": [820, 1180, "ipad", [24, 20, 0, 0]],
  "1180": [1180, 820, "ipad", [24, 20, 0, 0]],
  "1440": [1440, 900, "desktop", [0, 0, 0, 0]],
  and393: [393, 852, "android", [24, 0, 0, 0]],
};

// Test-only page hooks, added before the app runs: a QR "decoder" fed by window.__qr (the fake camera shows no QR),
// navigator.standalone for a Home Screen app, an alert subscription that "works" (headless Edge has no push service),
// long-task timing and a log of the app's pushState/replaceState calls.
function hookSource(cfg) {
  return `(() => {
    const cfg = ${JSON.stringify(cfg)};
    // The phone's saved list, written once per setup before the app's first line runs (no extra page load).
    if (cfg.seed) {
      try {
        if (sessionStorage.getItem("__lmkSeed") !== cfg.seedId) {
          localStorage.clear();
          localStorage.setItem("lmk.v1", cfg.seed);
          sessionStorage.setItem("__lmkSeed", cfg.seedId);
        }
      } catch {}
    }
    window.__lt = [];
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push(Math.round(e.duration)); }).observe({ type: "longtask", buffered: true }); } catch {}
    window.__qr = null;
    window.BarcodeDetector = class { static async getSupportedFormats() { return ["qr_code"]; }
      async detect() { return window.__qr ? [{ rawValue: window.__qr }] : []; } };
    if (cfg.standalone) Object.defineProperty(Navigator.prototype, "standalone", { get: () => true, configurable: true });
    if (cfg.noCamera) navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error("denied"));
    if (cfg.noPush) { try { delete window.PushManager; } catch {} }
    if (cfg.subFail && window.PushManager) {
      PushManager.prototype.getSubscription = async function () { return null; };
      PushManager.prototype.subscribe = async function () { throw new Error("push service unavailable"); };
    }
    if (cfg.pushOn && window.PushManager) {
      const fake = { endpoint: "https://push.example.invalid/fake-endpoint", expirationTime: null,
        options: {}, getKey: () => new ArrayBuffer(65), unsubscribe: async () => true,
        toJSON() { return { endpoint: this.endpoint, expirationTime: null, keys: { p256dh: "BFAKE", auth: "FAKE" } }; } };
      PushManager.prototype.getSubscription = async function () { return fake; };
      PushManager.prototype.subscribe = async function () { return fake; };
    }
  })();`;
}

export async function launch() {
  const profile = mkdtempSync(join(tmpdir(), "lmk-edge-"));
  const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--remote-debugging-port=0",
    `--user-data-dir=${profile}`, "--no-first-run", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
    "--autoplay-policy=no-user-gesture-required", "--renderer-process-limit=2",
    ...(process.env.LMK_HOSTIP ? [`--host-resolver-rules=MAP localhost ${process.env.LMK_HOSTIP}`] : []), "about:blank"], { stdio: "ignore" });
  let ws, id = 0, hookId = null, closed = false;
  const waiting = new Map();
  const listeners = [];
  const d = { pid: edge.pid, errors: [], logs: [], dialogs: [], dialogPolicy: "accept", safeArea: null };

  function send(method, params = {}) {
    const n = ++id;
    ws.send(JSON.stringify({ id: n, method, params }));
    return new Promise((resolve, reject) => waiting.set(n, { resolve, reject }));
  }
  async function evaluate(expr) {
    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || "evaluate failed");
    return r.result.value;
  }
  // Polls `expr` until it is truthy; returns its value, or false after `ms` (and says which wait ran out).
  async function waitFor(expr, ms = 20000, label = expr, quiet = false) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      try {
        const v = await evaluate(expr);
        if (v) return v;
      } catch {
        // the page is still loading
      }
      await sleep(80);
    }
    if (!quiet) console.log("  wait ran out:", label.slice(0, 100));
    return false;
  }

  // Connect to the browser's page over the port it chose.
  let port = 0;
  for (let i = 0; i < 120 && !port; i++) {
    const f = join(profile, "DevToolsActivePort");
    try {
      if (existsSync(f)) port = Number(readFileSync(f, "utf8").split(/\r?\n/)[0]) || 0;
    } catch {
      // Edge is still writing it
    }
    if (!port) await sleep(250);
  }
  if (!port) throw new Error("Edge did not start");
  let wsUrl = "";
  for (let i = 0; i < 80 && !wsUrl; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      wsUrl = list.find((t) => t.type === "page")?.webSocketDebuggerUrl || "";
    } catch {
      // still starting
    }
    if (!wsUrl) await sleep(250);
  }
  if (!wsUrl) throw new Error("Edge has no page");
  ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result);
      return;
    }
    if (!m.method) return;
    if (m.method === "Runtime.exceptionThrown") {
      d.errors.push("exception: " + String(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text).split("\n")[0].slice(0, 200));
    } else if (m.method === "Runtime.consoleAPICalled" && (m.params.type === "error" || m.params.type === "assert")) {
      d.errors.push("console.error: " + m.params.args.map((a) => a.value ?? a.description).join(" ").slice(0, 200));
    } else if (m.method === "Network.responseReceived") {
      const u = m.params.response.url;
      if (u.startsWith(ORIGIN) && !u.startsWith(`${ORIGIN}/v1/`) && !u.endsWith("/favicon.ico") && m.params.response.status >= 400) d.errors.push(`site file ${m.params.response.status}: ${u}`);
    } else if (m.method === "Log.entryAdded") {
      d.logs.push(`${m.params.entry.level} ${m.params.entry.source}: ${String(m.params.entry.text).slice(0, 160)} ${m.params.entry.url || ""}`);
    } else if (m.method === "Page.javascriptDialogOpening") {
      d.dialogs.push({ type: m.params.type, message: m.params.message });
      send("Page.handleJavaScriptDialog", { accept: d.dialogPolicy !== "dismiss" }).catch(() => {});
    }
    for (const l of [...listeners]) l(m);
  });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Log.enable");

  async function go(url, ready = null, settle = 200) {
    const loaded = new Promise((r) => {
      const f = (m) => {
        if (m.method === "Page.loadEventFired") {
          listeners.splice(listeners.indexOf(f), 1);
          r();
        }
      };
      listeners.push(f);
    });
    await send("Page.navigate", { url });
    await Promise.race([loaded, sleep(15000)]);
    if (ready) await waitFor(ready);
    await sleep(settle);
  }

  async function hooks(cfg) {
    if (hookId) await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: hookId });
    hookId = (await send("Page.addScriptToEvaluateOnNewDocument", { source: hookSource(cfg) })).identifier;
  }

  async function device(sizeKey) {
    const [w, h, kind, inset] = SIZES[sizeKey];
    await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: kind !== "desktop" });
    const ua = { iphone: IPHONE_UA, ipad: IPAD_UA, android: ANDROID_UA }[kind] || DESKTOP_UA;
    await send("Emulation.setUserAgentOverride", { userAgent: ua });
    await send("Emulation.setTouchEmulationEnabled", { enabled: kind !== "desktop", maxTouchPoints: kind !== "desktop" ? 5 : 1 });
    try {
      await send("Emulation.setSafeAreaInsetsOverride", { insets: { top: inset[0], bottom: inset[1], left: inset[2], right: inset[3] } });
      d.safeArea = true;
    } catch (e) {
      d.safeArea = String(e.message || e);
    }
  }

  async function permission(setting, origin = ORIGIN) {
    await send("Browser.setPermission", { permission: { name: "notifications" }, setting, origin });
  }

  async function offline(on) {
    await send("Network.emulateNetworkConditions", { offline: on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  }

  // The slide between screens (.22 s) and any other one-shot animation has ended.
  const RUNNING = `document.getAnimations().filter((a) => a.effect && a.effect.getComputedTiming().iterations !== Infinity && a.playState === "running")`;
  const settled = async () => {
    const ok = await waitFor(`${RUNNING}.length === 0`, 1500, "animations finished", true);
    if (!ok && process.env.LMK_DEBUG) console.log("   still running:", await evaluate(`JSON.stringify(${RUNNING}.map((a) => [a.animationName || a.transitionProperty, a.effect.target?.id || a.effect.target?.className, Math.round(a.currentTime), a.effect.getComputedTiming().duration]))`).catch((e) => String(e)));
    // A page that gets no frames (a busy PC) leaves a slide at its start: it is finished by hand, so a photo never
    // shows a screen halfway in.
    if (!ok) await evaluate(`${RUNNING}.forEach((a) => a.finish()); true`).catch(() => {});
    return ok;
  };

  async function screenshot(file, { full = false, maxHeight = 8000 } = {}) {
    const { writeFileSync } = await import("node:fs");
    await settled();
    let opts = { format: "png" };
    if (full) {
      const [w, height] = await evaluate("[innerWidth, Math.max(document.documentElement.scrollHeight, innerHeight)]");
      opts = { ...opts, captureBeyondViewport: true, clip: { x: 0, y: 0, width: w, height: Math.min(height, maxHeight), scale: 1 } };
    }
    const shot = await send("Page.captureScreenshot", opts);
    writeFileSync(file, Buffer.from(shot.data, "base64"));
  }

  // A real click (mouse press and release in the middle of the element, after scrolling it into view), so a control
  // covered by something else, or too small to hit, fails here as it would for a thumb. Returns what it hit.
  async function click(selectorOrExpr, { expr = false } = {}) {
    const find = expr ? selectorOrExpr : `document.querySelector(${JSON.stringify(selectorOrExpr)})`;
    const hit = await evaluate(`(() => { const n = ${find}; if (!n) return { missing: true };
      n.scrollIntoView({ block: "center", inline: "center" }); const r = n.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2; const top = document.elementFromPoint(x, y);
      return { x, y, w: r.width, h: r.height, ok: !!top && (n === top || n.contains(top) || top.contains(n)),
        top: top ? (top.id || top.className || top.tagName) : null }; })()`);
    if (hit.missing) return { missing: true };
    if (hit.ok) {
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: hit.x, y: hit.y });
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x: hit.x, y: hit.y, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: hit.x, y: hit.y, button: "left", clickCount: 1 });
    }
    return hit;
  }

  const KEYS = { Backspace: ["Backspace", 8, ""], Enter: ["Enter", 13, "\r"], " ": ["Space", 32, " "], Escape: ["Escape", 27, ""], Tab: ["Tab", 9, ""] };
  async function key(k) {
    const [code, vk, text] = KEYS[k];
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, text: text || undefined });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
  }

  async function typeText(text) {
    await send("Input.insertText", { text });
  }

  // A finger dragging down the page from y0 to y1 (pull to refresh).
  async function drag(x, y0, y1) {
    // The browser may not answer a touch while the page is busy with it: each one waits 3 s at most.
    const touch = (type, y) => Promise.race([send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] }), sleep(3000)]);
    await touch("touchStart", y0);
    for (let i = 1; i <= 8; i++) await touch("touchMove", y0 + ((y1 - y0) * i) / 8);
    await touch("touchEnd", y1);
  }

  d.send = send;
  d.evaluate = evaluate;
  d.waitFor = waitFor;
  d.go = go;
  d.hooks = hooks;
  d.device = device;
  d.permission = permission;
  d.offline = offline;
  d.settled = settled;
  d.screenshot = screenshot;
  d.click = click;
  d.key = key;
  d.typeText = typeText;
  d.drag = drag;

  d.close = async () => {
    if (closed) return;
    closed = true;
    try {
      await Promise.race([send("Browser.close"), sleep(3000)]);
    } catch {
      // gone
    }
    try {
      ws.close();
    } catch {
      // closed
    }
    // Anything of this Edge still alive (its own process tree, by id) goes.
    for (let i = 0; i < 20; i++) {
      const alive = spawnSync("tasklist", ["/FI", `PID eq ${edge.pid}`, "/NH"], { encoding: "utf8" }).stdout.includes(String(edge.pid));
      if (!alive) break;
      if (i === 8) spawnSync("taskkill", ["/PID", String(edge.pid), "/T", "/F"]);
      await sleep(500);
    }
    for (let i = 0; i < 40; i++) {
      try {
        rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });
        return;
      } catch {
        await sleep(1000);
      }
    }
    console.error("profile not removed:", profile);
  };
  return d;
}
