// First run and "can't reach": what this device needs (Tailscale on it and on each PC, signed in to the same
// account), where the help page is, and why a PC doesn't answer. Pure, so node --test covers it.
import { APP_NAMES } from "./status.mjs";

// Let Me Know's setup guide on the downloads site ("Setup help"): what the first-run card leaves out. It asks for the
// downloads code where that wasn't given yet.
export const HELP = "https://dmf-downloads.dmftrading.workers.dev/setup/let-me-know";
export const TERMS = "https://dmf-downloads.dmftrading.workers.dev/terms";
export const TAILSCALE_DOWNLOAD = "https://tailscale.com/download";
// Where the owner of a Tailscale network turns on HTTPS certificates (MagicDNS must be on too).
export const TAILSCALE_DNS = "https://login.tailscale.com/admin/dns";

// Why PCs that didn't answer /v1/status can't be reached, from what else answered. Each failed app gets one of:
//   "network"   this device has no network at all;
//   "none"      no PC answers anything, of two or more: they are all off, or Tailscale is off here. That can't be told apart;
//   "pc"        other PCs answer, this one doesn't (it is off or asleep, or Tailscale is off on it);
//   "app"       another app on the same PC answers, this one doesn't: that app isn't open;
//   "slow"      the PC's app answers /v1/hello but its status didn't come through;
//   "unknown"   only one PC, and nothing answers: Tailscale here, or that PC, can't be told apart.
// apps: [{ key, pc (machine id or name), ok (its status answered), hello (true | false | null when not asked) }].
export function reachCauses({ online = true, apps = [] } = {}) {
  const out = new Map();
  const failed = apps.filter((a) => !a.ok);
  if (!failed.length) return out;
  if (!online) {
    for (const a of failed) out.set(a.key, "network");
    return out;
  }
  const answers = (a) => a.ok || a.hello === true;
  const machines = new Set(apps.map((a) => a.pc));
  const anyAnswer = apps.some(answers);
  for (const a of failed) {
    if (a.hello === true) out.set(a.key, "slow");
    else if (apps.some((b) => b !== a && b.pc === a.pc && answers(b))) out.set(a.key, "app");
    else if (apps.some((b) => b.pc !== a.pc && answers(b))) out.set(a.key, "pc");
    else if (!anyAnswer && machines.size > 1) out.set(a.key, "none");
    else out.set(a.key, "unknown");
  }
  return out;
}

// The line under a PC's app that can't be reached: what is wrong, in plain words, and the next step.
export function reachHint(cause, { device = "the PC", app = "", here = "this device" } = {}) {
  const name = APP_NAMES[app] || "the app";
  switch (cause) {
    case "network":
      return `${cap(here)} has no internet connection. Turn on Wi-Fi or mobile data.`;
    case "none":
      return `Your PCs don't answer. Are they on? If they are, open Tailscale on ${here} and check that it is on, with the same account.`;
    case "pc":
      return `Your other PCs answer, so Tailscale works here. Check that ${device} is on and awake, with Tailscale on and ${name} open.`;
    case "app":
      return `${device} answers, but ${name} on it doesn't. Open ${name} on ${device}.`;
    case "slow":
      return `${name} on ${device} answers, but its status didn't come through. If this keeps happening, restart ${name} there.`;
    default:
      return `Check that Tailscale is on, here and on ${device}, that ${device} is on, and that ${name} is open there.`;
  }
}

// The line at the top of the list when nothing gets through at all, "" when something does. `causes`: reachCauses'
// answers for the PCs that failed; `total`: how many apps are paired.
export function connText({ online = true, causes = [], total = 0, here = "this device" } = {}) {
  if (!total) return "";
  if (!online || (causes.length === total && causes.every((c) => c === "network"))) {
    return `${cap(here)} is offline. Below is what your PCs said last. It carries on by itself once you're back online.`;
  }
  if (causes.length === total && causes.every((c) => c === "none")) return reachHint("none", { here });
  return "";
}

// A pairing that got no answer from the address: why, from /v1/hello there and the PCs paired before.
// helloOk: the address answered /v1/hello; othersOk: a PC paired before answers now; others: PCs paired before.
export function pairReachText({ online = true, helloOk = false, othersOk = false, others = 0, here = "this device" } = {}) {
  if (!online) return `${cap(here)} has no internet connection. Turn on Wi-Fi or mobile data, then try again.`;
  if (helloOk) return "That PC answers, but the pairing didn't go through. Try again.";
  if (othersOk) return "Your other PCs answer, so Tailscale works here. Check the address, and that the PC is on with Tailscale on and the app open.";
  if (others) return `Neither this PC nor the ones paired before answer. Are they on? If they are, open Tailscale on ${here}, check that it is on, then try again.`;
  return "Can't reach that PC. Check the address, that Tailscale is on here and on the PC with the same account, and that the PC is on.";
}

// Why a test alert didn't go out, and the next step: { text }, with `resend` when the PC only lacks this device's
// address, and `renew` when that address is dead (PROTOCOL.md, POST /v1/devices/me/test). `e`: an ApiError (lib/api.mjs).
export function testFailed(e, { device = "the PC", app = "" } = {}) {
  const name = APP_NAMES[app] || "the app";
  const said = (e && e.data) || {};
  switch (e && e.kind) {
    case "offline":
      return { text: `No test alert: ${device} doesn't answer. Check that it is on, that ${name} is open there and that Tailscale is on, here too. Then try again.` };
    case "token":
      return { text: `No test alert: ${device} no longer knows this device. Remove ${name} on ${device} below, then pair it again.` };
    case "slow":
      return { text: "No test alert: that was too many in a short time. Wait a minute, then try again." };
  }
  if (said.error === "no push") return { text: `No test alert: ${device} didn't have this device's alert address. It is being sent now. Try again in a few seconds.`, resend: true };
  if (said.error === "push failed") {
    if (said.status === 404 || said.status === 410) return { text: "No test alert: this device's alert address had run out. A new one is being made. Try again in a few seconds.", renew: true };
    if (said.status === 401 || said.status === 403) return { text: `No test alert: the alert service refused ${name} on ${device}. Restart ${name} there, then try again.` };
    return { text: "No test alert: the alert service didn't take it just now. Try again in a few minutes." };
  }
  if (e && e.status === 404) return { text: `No test alert: this version of ${name} on ${device} can't send one. Update it there.` };
  return { text: `No test alert: ${name} on ${device} had a problem. Restart it there, then try again.` };
}

// A test alert that was sent and taken, and didn't come (Settings).
export const LOST = "The test alert didn't arrive. Tap Repair, then send another.";
// The same after Repair: a new address didn't help. homeScreen: this is the Home Screen app.
export const lostAgain = (homeScreen) => "The test alert still didn't arrive. Restart this device, then send another. "
  + (homeScreen ? "If that doesn't help, remove Let Me Know from the Home Screen, add it again and pair your PCs." : "If that doesn't help, clear this site's data in the browser and pair your PCs again.");
// Repair, Turn on alerts and the test alert need the internet. Nothing was changed: the address there is stays.
export const NO_NET = "This device has no internet connection, so nothing was changed. Turn on Wi-Fi or mobile data, then try again.";
// Turning alerts on failed. homeScreen: this is the Home Screen app of a phone or iPad.
export const alertsFailed = (homeScreen) => "Alerts didn't turn on. Try again. If it keeps failing, "
  + (homeScreen ? "remove the app from the Home Screen, add it again and pair once more." : "clear this site's data in the browser and pair once more.");
// A browser without alerts (an iPhone or iPad has its own cards for that).
export const NO_ALERTS = "This browser can't get alerts. Open this page in another one, such as Chrome or Edge, and pair there.";
// The browser gives no answer about alerts.
export const STUCK = "Close Let Me Know and open it again. If this stays, restart this device.";
// Alerts are blocked: where to allow them. device: lib/status.mjs guessDeviceName. On an Android phone the installed app
// has a switch of its own, apart from the browser's.
export function blockedText(device, homeScreen) {
  const site = "llow notifications for this site in the browser's site settings, then come back here.";
  if (device === "iPhone" || device === "iPad") return `Open the ${device}'s Settings, then Notifications, then Let Me Know, and turn on Allow Notifications. Then come back here.`;
  return homeScreen && device === "Android phone" ? `Hold the Let Me Know icon, tap App info, then Notifications, and turn them on. If they are on there, a${site}` : `A${site}`;
}

// The way to "Pair a phone" on a PC. Every app has it in its Settings, under a name of its own.
export function pairWhere(device, app) {
  return `On ${device}, open ${APP_NAMES[app] || "the app"}'s Settings, look for phone alerts, then Pair a phone.`;
}

// What Repair came to: [text, whether it worked]. untold: the PCs that couldn't be given the new address yet; refused:
// those that no longer know this device; told: how many have it. button: what the button for it is called now.
export function repaired({ error = "", untold = [], refused = [], told = 1, button = "Repair" } = {}) {
  if (error === "stuck") return [STUCK, false];
  if (error === "network") return [NO_NET, false];
  if (error) return [`Repair didn't work. Close Let Me Know, open it again and tap ${button}.`, false];
  const out = [];
  if (untold.length) out.push(`${told ? "Repaired, except on" : "Not repaired yet on"} ${nameList(untold)}: that follows when it answers.`);
  if (refused.length) out.push(`${nameList(refused)} ${new Set(refused).size > 1 ? "no longer know" : "no longer knows"} this device: pair it again.`);
  return out.length ? [out.join(" "), false] : ["Repaired. Send a test alert to check.", true];
}

// PCs that don't have this device's new alert address yet, as one line for all of them and the reason behind it.
// pcs: [{ name, app, kind }], kind: why the last try failed ("offline", or the PC answered with an error).
export function owedNote(pcs) {
  const names = [...new Set(pcs.map((p) => p.name))];
  if (!names.length) return { text: "", why: "" };
  const off = pcs.filter((p) => p.kind === "offline").map((p) => p.name), wrong = pcs.filter((p) => p.kind !== "offline");
  const why = [];
  if (off.length) why.push(`This device has a new alert address. ${nameList(off)} ${new Set(off).size > 1 ? "get" : "gets"} it when it answers while Let Me Know is open.`);
  if (wrong.length) why.push(`${nameList(wrong.map((p) => `${APP_NAMES[p.app] || "The app"} on ${p.name}`))} answered with an error. If this stays, restart it there.`);
  return { text: `Alerts not set up yet on ${names.length > 1 ? `${names.length} PCs` : names[0]}`, why: why.join(" ") };
}

function cap(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// Names as a list a person reads: "Office PC", "Office PC and Farm PC", "A, B and C".
export function nameList(names) {
  const u = [...new Set(names.filter(Boolean))];
  return u.length < 2 ? u[0] || "" : `${u.slice(0, -1).join(", ")} and ${u[u.length - 1]}`;
}

// PCs whose alerts can't reach this device: their alert key isn't the one it subscribes with, and it can only have one.
// `others`: a name or a list.
export function keyWarning(others) {
  const list = [...new Set([others].flat().filter(Boolean))];
  return `${nameList(list)} can't send alerts here. ${list.length > 1 ? "Their" : "Its"} status still shows.`;
}

// Why, and the next step. `pcs`: [{ name, mine }], mine as the PC said it (lib/network.mjs): true for the person's own
// Tailscale account, false for another one, undefined while it isn't known.
export function keyWhy(pcs) {
  const of = (mine) => [...new Set(pcs.filter((p) => p.mine === mine).map((p) => p.name).filter(Boolean))];
  const other = of(false), own = of(true), unknown = of(undefined), out = [];
  if (other.length) out.push(`This device can take alerts from the PCs of one Tailscale account only, and ${nameList(other)} ${other.length > 1 ? "use" : "uses"} another. If it is your own PC, sign in to Tailscale there with the same account as here.`);
  if (own.length) out.push(`${nameList(own)} ${own.length > 1 ? "don't" : "doesn't"} have the alert key of your other PCs yet. It comes by itself: leave your PCs and Tailscale on for 10 minutes. If this stays, update the app there.`);
  if (unknown.length) out.push(`This device can take alerts only from PCs that share one alert key. Check that ${nameList(unknown)} and your other PCs use the same Tailscale account as this device: they then share it by themselves.`);
  return out.join(" ");
}
