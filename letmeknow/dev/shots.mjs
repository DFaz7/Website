// A photo of every state (dev/states.mjs) at 375x667, 393x852, 430x932, 820x1180, 1180x820 and 1440x900, dark and light,
// the whole page, in headless Edge. Also writes metrics.json: for each photo, whether the page scrolls sideways, which
// controls are under 44 px, what sticks out past the right edge, and page errors.
//
//   python letmeknow/dev/mock_pc.py --quiet      (in another terminal)
//   node letmeknow/dev/shots.mjs --out=<folder> [--only=<part of a state id>] [--sizes=375,393] [--themes=dark]
//                                [--badge="Sign Me Up"]   (SMU's badge worded as SMU's next release names the app)
//
// Each state is brought up once per kind of device (phone, iPad, desktop); the other sizes of that kind and the other
// theme are the same page resized and switched, which is what the app does itself when a phone turns or Settings
// changes the theme. States that change by themselves (the Done step closes after 2 s) are made again for each size.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, sleep, SIZES as DEVICE_SIZES } from "./driver.mjs";
import { STATES, setup } from "./states.mjs";

const arg = (name, def = "") => (process.argv.find((a) => a.startsWith(`--${name}=`)) || "").slice(name.length + 3) || def;
const OUT = arg("out", "lmk-shots");
const ONLY = arg("only").split(",").filter(Boolean);
const SIZES = arg("sizes", "375,393,430,820,1180,1440").split(",");
const THEMES = arg("themes", "dark,light").split(",");
const BADGE = arg("badge");
mkdirSync(OUT, { recursive: true });

const KIND = { "320": "phone", "375": "phone", "393": "phone", "430": "phone", "820": "ipad", "1180": "ipad", "1440": "desktop", and393: "android" };
// An iPhone-only state has no desktop copy; the Android first-run card only on an Android phone.
const IPHONE_ONLY = ["firstrun-safari-tab", "alerts-install-safari", "add-scan-safari-tab", "alerts-old-ios"];
const ANDROID_ONLY = ["firstrun-android"];
const SELF_CHANGING = ["paired-done-alerts-on", "paired-done-other-key", "paired-done-alerts-blocked", "paired-first-pc"];

// What is wrong with the page as photographed.
const PROBE = `(() => {
  const vw = innerWidth;
  const sideways = document.documentElement.scrollWidth > vw;
  const wide = [...document.querySelectorAll("body *")].filter((n) => { const r = n.getBoundingClientRect(); return r.width && r.right > vw + 1 && getComputedStyle(n).position !== "fixed"; }).slice(0, 5).map((n) => n.id || n.className || n.tagName);
  const small = [...document.querySelectorAll("button, a, input, [role=button], summary")].filter((n) => {
    const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.height < 44 || r.width < 44) && n.getClientRects().length && !n.closest("[hidden]") && !n.closest(".sr-only");
  }).map((n) => (n.id || n.className || n.tagName) + " " + Math.round(n.getBoundingClientRect().width) + "x" + Math.round(n.getBoundingClientRect().height) + " '" + (n.textContent || n.getAttribute("aria-label") || "").trim().slice(0, 24) + "'");
  // Text cut off with an ellipsis (or clipped) where it overflows its box
  const clipped = [...document.querySelectorAll("body *")].filter((n) => n.children.length === 0 && n.textContent.trim() && n.getClientRects().length
    && !n.closest("[hidden]") && (n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 2) && getComputedStyle(n).display !== "inline").slice(0, 6)
    .map((n) => (n.id || n.className || n.tagName) + " '" + n.textContent.trim().slice(0, 30) + "'");
  return { sideways, wide, small: [...new Set(small)].slice(0, 20), clipped, height: document.documentElement.scrollHeight };
})()`;

const metrics = {};
const d = await launch();
try {
  const sizesOf = (kind) => SIZES.filter((s) => KIND[s] === kind);
  for (const st of STATES) {
    if (ONLY.length && !ONLY.some((o) => st.id.includes(o))) continue;
    for (const kind of ["phone", "ipad", "desktop"]) {
      let sizes = sizesOf(kind);
      if (!sizes.length) continue;
      if (kind === "desktop" && IPHONE_ONLY.includes(st.id)) continue;
      if (ANDROID_ONLY.includes(st.id)) {
        if (kind !== "phone") continue;
        sizes = ["and393"];
      }
      const again = SELF_CHANGING.includes(st.id);
      let made = false;
      for (const size of sizes) {
        if (!made || again) {
          await setup(d, { ...st, theme: "dark" }, size);
          made = true;
        } else {
          const [w, h] = DEVICE_SIZES[size];
          await d.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: kind !== "desktop" });
          await sleep(500);
          await d.settled();
        }
        for (const theme of THEMES) {
          await d.evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
          await sleep(150);
          if (BADGE) await d.evaluate(`for (const s of document.querySelectorAll(".app-smu > span")) s.textContent = ${JSON.stringify(BADGE)}; true`);
          const name = `${st.id}${BADGE ? "+badge" : ""}__${size}__${theme}`;
          await d.screenshot(join(OUT, `${name}.png`), { full: true, maxHeight: 6000 });
          metrics[name] = await d.evaluate(PROBE).catch((e) => ({ error: String(e.message) }));
          if (d.errors.length) metrics[name].errors = [...d.errors];
        }
      }
    }
    console.log("shot", st.id);
  }
} finally {
  await d.close();
}
writeFileSync(join(OUT, "metrics.json"), JSON.stringify(metrics, null, 1));
const bad = Object.entries(metrics).filter(([, m]) => m.sideways || m.small?.length || m.clipped?.length || m.errors?.length || m.error);
console.log(`${Object.keys(metrics).length} photos, ${bad.length} with something to look at`);
