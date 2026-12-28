// "Report a problem": the text a person sends to the people who make the app. It is made on this device from what the app
// already knows, so it works with every PC off and without Tailscale, and this app sends it nowhere: the person does, with
// Share, an email or Copy. Pure, so node --test covers it.
//
// facts: { version, ua, touchPoints, homeScreen, online, permission, about: "alerts" | "reach" | "pair" | "" (where it was
//   tapped from), alerts (push.alertsState), failed (turning them on failed), again (they need turning on again),
//   lost (when a test alert didn't come), lostAgain (after Repair too), otherKeys (apps that can't send here), lastAlert,
//   pairing: { at, text } | null (the last pairing that failed, in the app's own words),
//   pcs: [{ app, machine (1, 2...), version, state: "ok" | "offline" | "token" | "error" | "", why (setup.reachCauses), seen }],
//   atPc: which of them it was tapped under, -1 for none }
// Only these are read, and what comes from a PC only if it is one of the known words: no name, address, token or key.
import * as setup from "./setup.mjs";
import { APP_NAMES, agoText, guessDeviceName, whenText } from "./status.mjs";

export const MAIL = "info@dmftrading.co.uk";
export const MAX_SAID = 1000; // the box takes this much
const PAIRING_MS = 30 * 60_000; // a pairing that failed longer ago is no longer what is wrong
const LINK_MAX = 2000; // Windows opens no longer mail link, and says nothing

export function reportId(bytes = globalThis.crypto.getRandomValues(new Uint8Array(3))) {
  return `LMK-${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// ---------- What is wrong, and what to try ----------

// { wrong, since, fix }: one plain sentence each, `since` 0 when it isn't known.
export function trouble(f, now) {
  const device = guessDeviceName(f.ua, f.touchPoints), here = device === "This device" ? "this device" : `this ${device}`;
  const phone = f.homeScreen && device !== "This device";
  const pcs = f.pcs || [];
  const all = [];
  const add = (about, wrong, fix, since = 0) => all.push({ about, wrong, fix, since: since > 0 && since <= now ? since : 0 });

  if (!f.online) add("reach", `${cap(here)} has no internet connection.`, setup.reachHint("network", { here }).replace(/^.*?\. /, ""));
  if (f.pairing && (f.about === "pair" || now - f.pairing.at < PAIRING_MS)) add("pair", "A PC couldn't be paired.", f.pairing.text, f.pairing.at);
  if (f.alerts === "blocked") add("alerts", `Alerts are blocked on ${here}.`, setup.blockedText(device, f.homeScreen));
  if (f.alerts === "stuck") add("alerts", "Alerts can't be checked.", setup.STUCK);
  if (f.lost) add("alerts", "Alerts don't arrive.", f.lostAgain ? setup.lostAgain(phone) : setup.LOST, f.lost);
  if (f.alerts === "off" && f.failed) add("alerts", "Alerts didn't turn on.", setup.alertsFailed(phone).replace(/^.*?\. /, ""));
  if (f.alerts === "off" && f.again) add("alerts", "Alerts need turning on again.", "Tap Turn on, on the list or in Settings.");

  // Tapped under an app that is in trouble: only that one counts. (When no PC answers it is all of them.)
  const at = f.about === "reach" ? pcs[f.atPc] : null, one = !!at && at.why !== "none" && ["token", "error", "offline"].includes(at.state);
  const those = one ? [at] : pcs;
  const token = those.find((p) => p.state === "token"), broken = those.find((p) => p.state === "error"), off = those.filter((p) => p.state === "offline");
  if (token) add("reach", `A PC no longer knows ${here}.`, `${setup.pairWhere("the PC", token.app)} After that, tap Pair again on the list here.`);
  if (broken) add("reach", `${APP_NAMES[broken.app] || "An app"} on a PC answers with an error.`, "Restart it on the PC.");
  if (off.length && f.online) {
    // A PC is off when no app on it answers.
    const count = new Set(pcs.map((p) => p.machine)).size;
    const silent = [...new Set(off.map((p) => p.machine))].filter((m) => pcs.every((p) => p.machine !== m || (p.state === "offline" && p.why !== "slow")));
    const p = off.find((x) => silent.includes(x.machine)) || off[0];
    const wrong = p.why === "slow" ? `${APP_NAMES[p.app] || "An app"} on a PC answers, but its status doesn't come.` : !silent.length ? `${APP_NAMES[p.app] || "An app"} on a PC doesn't answer.` : count === 1 ? "The PC doesn't answer."
      : one ? "A PC doesn't answer." : silent.length === count ? `None of the ${count} PCs answers.` : `${silent.length} of ${count} PCs ${silent.length === 1 ? "doesn't" : "don't"} answer.`;
    const of = silent.length ? off.filter((x) => silent.includes(x.machine)) : [p];
    add("reach", wrong, cap(setup.reachHint(p.why, { device: "the PC", app: p.app, here }).replace(/^Your PCs don't answer\. /, "")), Math.max(0, ...of.map((x) => x.seen || 0)));
  }
  if (f.otherKeys) add("alerts", `${f.otherKeys} ${f.otherKeys === 1 ? "app" : "apps"} can't send alerts here.`, "If it is on your own PC, check that Tailscale there uses the same account as here.");
  if (f.alerts === "install") add("alerts", `Alerts only work in the Home Screen app on ${here}.`, "In Safari tap Share, then Add to Home Screen, and open Let Me Know from there.");
  if (f.alerts === "old") add("alerts", "Alerts need iOS 16.4 or later.", `Update ${here} in Settings, General, Software Update.`);
  if (f.alerts === "none") add("alerts", "This browser can't get alerts.", setup.NO_ALERTS.replace(/^.*?\. /, ""));
  if (f.alerts === "nokey") add("alerts", "The paired PCs can't send alerts yet.", "Update the app on the PC.");
  if (!pcs.length) add("reach", `No PC is paired with ${here}.`, `Tap Add a PC. ${setup.pairWhere("the PC", "")}`);
  if (f.alerts === "off") add("alerts", "Alerts are off.", "Tap Turn on alerts.");
  return all.find((x) => x.about === f.about) || all[0] || { wrong: "The app sees no fault itself.", since: 0, fix: "Send a test alert in Settings, and write what you see." };
}

// ---------- The text ----------

// "iPhone, iOS 18.2, Safari 18.2", "Android 15, Chrome 142", "Windows, Edge 142". (No model: it says too much.)
export function deviceText(ua = "", touchPoints = 0) {
  const device = guessDeviceName(ua, touchPoints);
  const v = (re) => (re.exec(ua)?.[1] || "").replaceAll("_", ".");
  const ios = v(/OS (\d+(?:_\d+)*) like Mac/), android = v(/Android (\d+(?:\.\d+)*)/);
  const system = device === "iPhone" || device === "iPad" ? `${device}${ios ? `, iOS ${ios}` : ""}` : android ? `Android ${android}`
    : /Windows/.test(ua) ? "Windows" : /Macintosh/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "Not known";
  const browsers = [["Edge", /Edg(?:A|iOS)?\/(\d+)/], ["Samsung Internet", /SamsungBrowser\/(\d+)/], ["Firefox", /(?:Firefox|FxiOS)\/(\d+)/], ["Chrome", /(?:Chrome|CriOS)\/(\d+)/],
    ["Safari", /Version\/(\d+(?:\.\d+)?)/]];
  const b = browsers.find(([, re]) => re.test(ua));
  return b ? `${system}, ${b[0]} ${v(b[1])}` : system;
}

const ALERTS = { on: "on", off: "off", blocked: "blocked", install: "need the Home Screen app", old: "need a newer iOS", none: "not in this browser", nopc: "off, no PC is paired",
  nokey: "off, no PC can send them", stuck: "can't be checked", checking: "being checked" };
const ASKED = { granted: "allowed", denied: "not allowed", default: "not asked yet" };
const WHY = { network: "no internet here", none: "no PC answers", pc: "other PCs answer", app: "another app on that PC answers", slow: "the app is there, its status didn't come" };

function pcLine(p, now) {
  const version = /^\d+(\.\d+){0,3}$/.test(p.version || "") ? ` ${p.version}` : "";
  const why = WHY[p.why] ? `, ${WHY[p.why]}` : "";
  const says = p.state === "ok" ? "answers" : p.state === "token" ? "no longer knows this device" : p.state === "error" ? "answers with an error"
    : p.why === "slow" && p.state === "offline" ? WHY.slow
    : p.state === "offline" ? `no answer${p.seen > 0 ? ` since ${whenText(p.seen, now)}` : ""}${why}` : "not asked yet";
  return `PC ${Number(p.machine) || "?"}, ${APP_NAMES[p.app] || "another app"}${version}: ${says}`;
}

// The whole text, exactly as it goes. said: what the person typed, already through mask().
export function reportText({ id, said = "", facts: f, now }) {
  const t = trouble(f, now);
  const alerts = ALERTS[f.alerts] || "not known";
  return [
    `Let Me Know problem report ${id}`,
    `What is wrong: ${t.since ? `${t.wrong.replace(/\.$/, "")}, since ${whenText(t.since, now)}.` : t.wrong}`,
    `What to try: ${t.fix}`,
    "",
    `Please send this to ${MAIL}.`,
    `What happened: ${said.trim() || "(nothing written)"}`,
    "",
    `Made: ${new Date(now).toISOString().slice(0, 16).replace("T", " ")} UTC`,
    `Let Me Know ${f.version}, opened ${f.homeScreen ? "as an installed app" : "in the browser"}`,
    `Device: ${deviceText(f.ua, f.touchPoints)}`,
    `Internet: ${f.online ? "yes" : "no"}`,
    `Alerts: ${alerts}${f.lost ? `, a test alert didn't arrive${f.lostAgain ? ", after Repair too" : ""}` : ""}`,
    `Notifications: ${ASKED[f.permission] || "not known"}`,
    `Last alert: ${f.lastAlert > 0 && f.lastAlert <= now ? agoText(now - f.lastAlert) : "none yet"}`,
    ...((f.pcs || []).length ? [...f.pcs].sort((a, b) => a.machine - b.machine).map((p) => pcLine(p, now)) : ["No PC is paired"]),
    "",
    "Names, addresses, codes and alerts are left out.",
  ].join("\n");
}

// ---------- What a person types ----------

const EVERYDAY = new Set(["pc", "phone", "iphone", "ipad", "android phone", "android", "this device", "computer", "laptop", "mac", "windows", ...Object.values(APP_NAMES).map((n) => n.toLowerCase())]);

// Eight letters and digits that are no pairing code: 10000mAh, 1024x768, 3h45m20s, 2ndMarch.
const MEASURE = /^(?:\d{4,}[a-z]{1,4}|\d+x\d+|(?:\d+[dhms])+|\d{1,2}(?:st|nd|rd|th)[a-z]+)$/i;

// Whether hex groups with colons are an IPv6 address (Tailscale's: fd7a:115c:a1e0::1), not a time or a date.
const isIp6 = (s) => /\d[a-f]|[a-f]\d/i.test(s) || s.split(":").length > 7 || (s.includes("::") && /\d/.test(s) && /[a-f]|\d{3}/i.test(s));

// Without what must not go: the names this app knows (`hide`: PCs, tasks, this device), addresses, mail addresses, codes and
// long numbers. (No lookbehind anywhere in the app: an iPhone before iOS 16.4 can't read the file then, and nothing loads.)
export function mask(text, hide = []) {
  let s = String(text || "")
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[mail address]")
    .replace(/https?:\/\/[^\s<>"]+/gi, "[address]")
    .replace(/\b(?:[a-z0-9-]+\.)+(?:ts\.net|[a-z]{2,})(?::\d+)?(?:\/[^\s,;]*)?(?![\w.])/gi, (m) => (/[a-z0-9]{2}\.[a-z]{2}/i.test(m) ? "[address]" : m))
    .replace(/(^|[^\w:])\[?([0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,8}(?:(?:\.\d{1,3}){3})?)(?:%\w+)?(?:\]:\d+|\])?(?![\w:])/gi, (m, before, ip) => (isIp6(ip) ? `${before}[address]` : m))
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "[address]");
  const names = [...new Set(hide.filter((n) => typeof n === "string").map((n) => n.trim()))].filter((n) => n.length > 1 && /\D/.test(n) && !EVERYDAY.has(n.toLowerCase())).sort((a, b) => b.length - a.length);
  // (an iPhone types ’ for ')
  for (const n of names) s = s.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/['’]/g, "['’]")}(?![\\p{L}\\p{N}])`, "giu"), "$1[name]");
  return s
    .replace(/(^|[^\w-])([0-9A-HJKMNP-TV-Z]{4}[- ]?[0-9A-HJKMNP-TV-Z]{4})(?![\w-])/gi, (m, before, code) => (/\d/.test(code) && /[a-z]/i.test(code) && !MEASURE.test(code) ? `${before}[code]` : m)) // a pairing code
    .replace(/(^|[^\w-])[\w-]{20,}(?![\w-])/g, "$1[code]")
    .replace(/(^|[^\w.])\+?\d(?:[ -]?\d){5,}(?![\w.]*\d)/g, "$1[number]");
}

// The mail with the report in it: { href, whole }. whole false: it is too long for this system's mail link, so the mail only
// says where the report goes, and the app copies it.
export function mailLink(id, text, ua = "") {
  const link = (body) => `mailto:${MAIL}?subject=${encodeURIComponent(`Let Me Know problem ${id}`)}&body=${encodeURIComponent(body.replace(/\r?\n/g, "\r\n"))}`;
  const href = link(text);
  return href.length < LINK_MAX || !/Windows/.test(ua) ? { href, whole: true } : { href: link("Paste the report here."), whole: false };
}
