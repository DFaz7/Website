// Updating the app: the "A new version is ready" bar, the "Updating Let Me Know" card and what happens between the
// tap and the reload. createUpdater holds the whole course of it apart from the page, so node --test covers it.
export const SLOW_MS = 10_000; // a step this long gets a word of patience
export const FAIL_MS = 30_000; // and one this long has failed: the card says so and offers another try
export const ASK_MS = 4_000; // how long the site gets to say whether there is a version newer still

export const TEXT = {
  heading: "Updating Let Me Know",
  failedHeading: "The update didn't finish",
  start: "Getting the new version…",
  switch: "Switching to the new version…",
  open: "Opening the new version…",
  slow: "This is taking longer than usual. Still working on it.",
  failed: "The version you have still works, and nothing was lost.",
  footer: "Let Me Know opens again by itself.",
  offer: "A new version is ready.",
  offerButton: "Update",
  elsewhere: "Let Me Know was updated in another window.",
  elsewhereButton: "Reload",
};

// The version a worker script declares (its `const VERSION = "x.y.z"` line), or "" when it can't be read.
export function versionFromScript(src) {
  const m = /^\s*(?:export\s+)?const\s+VERSION\s*=\s*["'](\d+(?:\.\d+){1,3})["']/m.exec(String(src ?? ""));
  return m ? m[1] : "";
}

// The version line, or "" (the line is left out) when the version is unknown or the same as the running one.
export function versionLine(version, current = "") {
  const v = String(version ?? "").trim();
  if (!/^\d+(\.\d+){1,3}$/.test(v) || v === current) return "";
  return `Version ${v}`;
}

export function downloadText(done, total) {
  return `Downloading the new version (${done} of ${total} files)…`;
}

// One update at a time, from the offer to the reload.
//   reg        the service worker registration; container  navigator.serviceWorker
//   show(view) draws it: { phase, text, fraction }, phase
//                "none"       nothing to show
//                "offer"      the bar: a new version has been downloaded
//                "elsewhere"  the bar: another window of the app has already switched, this page is the old one
//                "updating"   the card, with how far it is (0 to 1; the parts of the job that are done)
//                "failed"     the card, with Try again and Close
//   reload()   opens the new version; idle()  whether this page may reload without anyone noticing
export function createUpdater({ reg, container, show, reload, idle = () => false, timers = globalThis }) {
  let phase = "none";
  let wanted = false; // Update was tapped and it hasn't failed
  let mine = null; // the worker being switched to
  let askedSite = false; // this tap has asked the site for a version newer than the one waiting
  let controlled = !!container.controller; // false on the very first open: that worker taking over is no update
  let reloading = false;
  let clocks = [];
  const watched = new WeakSet();

  let stopped = false; // another registration has taken this one's place

  function draw(p, text = "", fraction = 0) {
    if (stopped) return;
    phase = p;
    show({ phase: p, text, fraction });
  }
  function stopClocks() {
    for (const c of clocks) timers.clearTimeout(c);
    clocks = [];
  }
  function step(text, fraction) {
    stopClocks();
    draw("updating", text, fraction);
    clocks = [timers.setTimeout(() => draw("updating", TEXT.slow, fraction), SLOW_MS), timers.setTimeout(fail, FAIL_MS)];
  }
  function fail() {
    stopClocks();
    // The newest one got stuck on its way: the one that is here already will do.
    if (wanted && mine && reg.waiting && mine !== reg.waiting) return switchTo(reg.waiting);
    wanted = false;
    reloading = false;
    mine = null;
    draw("failed", TEXT.failed);
  }
  function open() {
    if (reloading) return;
    reloading = true;
    step(TEXT.open, 1);
    reload();
  }
  function offer() {
    // Not over the card, and not in place of "updated in another window".
    if (!wanted && (phase === "none" || phase === "offer")) draw("offer", TEXT.offer);
  }

  function watch(w) {
    if (!w || watched.has(w)) return;
    watched.add(w);
    w.addEventListener("statechange", () => {
      if (w.state === "installed") {
        if (wanted) switchTo(w);
        else if (container.controller) offer();
      } else if (wanted && w === mine && w.state === "activated") {
        step(TEXT.open, 0.9);
      } else if (w.state === "redundant") {
        if (wanted && w === mine) {
          // Replaced by a newer one: on with that. Else it didn't install or start.
          if (reg.waiting || reg.installing) go();
          else fail();
        } else if (phase === "offer" && !reg.waiting) draw("none");
      }
    });
  }
  function switchTo(w) {
    mine = w;
    watch(w);
    step(TEXT.switch, 0.7);
    w.postMessage("skip-waiting");
  }
  // A version can have been waiting here for days with a newer one on the site by now: switching to it would bring the
  // bar straight back after the reload. So the site is asked first, for a moment; without an answer the one here is used.
  function askSite() {
    askedSite = true;
    step(TEXT.start, 0.05);
    return Promise.race([reg.update().catch(() => {}), new Promise((r) => timers.setTimeout(r, ASK_MS))]).then(() => {
      if (wanted && !mine) go();
    });
  }
  function go() {
    if (reg.waiting && !askedSite) return askSite();
    if (reg.waiting && !reg.installing) return switchTo(reg.waiting);
    step(TEXT.start, 0.05);
    if (reg.installing) {
      mine = reg.installing;
      return watch(mine);
    }
    // Nothing waiting: ask the site again (a second try after a download that failed).
    return reg.update().then(() => {
      if (!wanted || mine) return;
      if (reg.waiting) switchTo(reg.waiting);
      else if (reg.installing) {
        mine = reg.installing;
        watch(mine);
      } else open(); // the newest version is already in place: only this page is old
    }).catch(() => {
      if (wanted) fail();
    });
  }

  container.addEventListener("controllerchange", () => {
    if (stopped) return;
    if (!controlled) {
      controlled = true;
      return;
    }
    if (wanted || idle()) open();
    else if (phase !== "updating") draw("elsewhere", TEXT.elsewhere);
  });
  reg.addEventListener("updatefound", () => watch(reg.installing));
  watch(reg.installing);
  watch(reg.waiting);
  if (reg.waiting && container.controller) offer();

  return {
    // The tap on Update, Reload or Try again. A second tap while one is going does nothing.
    press() {
      if (wanted || reloading) return;
      const elsewhere = phase === "elsewhere";
      wanted = true;
      mine = null;
      askedSite = false;
      if (elsewhere) open();
      else go();
    },
    // Close on the failed card: the old version carries on, and the offer comes back if there is still one.
    close() {
      if (phase !== "failed") return;
      draw("none");
      if (reg.waiting) offer();
    },
    // Not listened to any more: the app watches a new registration.
    stop() {
      stopClocks();
      stopped = true;
    },
    // How far the worker's own download is (its "progress" messages).
    progress(done, total) {
      if (wanted && total > 0 && !(mine && mine === reg.waiting)) step(downloadText(done, total), 0.05 + (0.6 * done) / total);
    },
  };
}
