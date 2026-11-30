// First run and "can't reach": what this device needs (Tailscale on it and on each PC, signed in to the same
// account), where the setup guide is, and why a PC doesn't answer. Pure, so node --test covers it.
import { APP_NAMES } from "./status.mjs";

// The shared setup guide on the downloads site (it asks for the downloads password). Its sections are anchors.
export const GUIDE = "https://dmf-downloads.dmftrading.workers.dev/start";
export const GUIDE_PHONE = `${GUIDE}#tailscale-phone`;
export const TAILSCALE_DOWNLOAD = "https://tailscale.com/download";
// Where the owner of a Tailscale network turns on HTTPS certificates (MagicDNS must be on too).
export const TAILSCALE_DNS = "https://login.tailscale.com/admin/dns";

// Which phone this is, for the install hints: "ios", "android" or "" (anything else).
export function platformOf(ua = "", touchPoints = 0) {
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) return "ios";
  if (/Android/.test(ua)) return "android";
  return "";
}

// Why PCs that didn't answer /v1/status can't be reached, from what else answered. Each failed app gets one of:
//   "network"   this device has no network at all;
//   "tailscale" no PC answers anything, and there are at least two PCs to tell by: Tailscale looks off here;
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
    else if (!anyAnswer && machines.size > 1) out.set(a.key, "tailscale");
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
    case "tailscale":
      return `None of your PCs answer, so Tailscale looks off on ${here}. Open the Tailscale app here, turn it on and check it uses the same account as your PCs.`;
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

// A pairing that got no answer from the address: why, from /v1/hello there and the PCs paired before.
// helloOk: the address answered /v1/hello; othersOk: a PC paired before answers now; others: PCs paired before.
export function pairReachText({ online = true, helloOk = false, othersOk = false, others = 0, here = "this device" } = {}) {
  if (!online) return `${cap(here)} has no internet connection. Turn on Wi-Fi or mobile data, then try again.`;
  if (helloOk) return "That PC answers, but the pairing didn't go through. Try again.";
  if (othersOk) return "Your other PCs answer, so Tailscale works here. Check the address, and that the PC is on with Tailscale on and the app open.";
  if (others) return `None of your PCs answer, so Tailscale looks off on ${here}. Open the Tailscale app here, turn it on, then try again.`;
  return "Can't reach that PC. Check the address, that Tailscale is on here and on the PC with the same account, and that the PC is on.";
}

function cap(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// Names as a list a person reads: "Office PC", "Office PC and Farm PC", "A, B and C".
export function nameList(names) {
  const u = [...new Set(names.filter(Boolean))];
  return u.length < 2 ? u[0] || "" : `${u.slice(0, -1).join(", ")} and ${u[u.length - 1]}`;
}

// PCs whose alerts can't reach this device (their alert key isn't the one it subscribes with): one warning with the
// next step. `others` are those PCs (a name or a list), `keyPcs` the PCs whose alerts do reach it.
export function keyWarning(others, keyPcs) {
  const list = [...new Set([others].flat().filter(Boolean))];
  const one = list.length === 1;
  const who = nameList(list);
  const from = keyFrom(keyPcs);
  return `${who} ${one ? "uses" : "use"} a different alert key from ${from}, so ${one ? "its" : "their"} alerts can't reach this device. `
    + `A device gets alerts from one alert key only: alerts from ${from} reach it. ${one ? `${who}'s status` : "Their status"} still shows here.`;
}

// The PCs whose alerts reach this device, named when there are one or two, else "your other PCs".
export function keyFrom(keyPcs) {
  const u = [...new Set(keyPcs.filter(Boolean))];
  return u.length && u.length <= 2 ? nameList(u) : "your other PCs";
}
