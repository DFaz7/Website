// The "What's new in Let Me Know" card: opens once, on the first open of a new version after an update, and again
// from Settings whenever it is wanted.
export const KEY = "lmk.whatsNewSeen";
export const MAX_POINTS = 8;
export const GROUPS = [["new", "New"], ["better", "Better"], ["fixed", "Fixed"]];

// Plain-English points per version, newest release last: { new: [], better: [], fixed: [] }, each group optional.
// Add the entry for a version when you release it: a test fails when the current version has none.
export const WHATS_NEW = {
  "2.7.2": {
    new: [
      "When you tap Update, a card now says “Updating Let Me Know”, with the new version number, until the app reopens by itself.",
      "The first time you open a new version, a “What’s new” card lists the changes in plain words.",
    ],
  },
  "2.8.0": {
    new: [
      "Pair one app on one PC, and your other apps are added within two minutes.",
      "A test alert now says whether it really arrived. If alerts stop coming, tap Repair in Settings.",
    ],
    better: [
      "Each PC shows as soon as it answers. One that is off no longer holds up the others.",
      "Answer a PC right on the alert’s page.",
      "QueFix shows who is near the front first, and never calls an old reading live.",
      "Shorter texts, and every page fits its screen, from a small phone to a very wide monitor.",
    ],
    fixed: [
      "An update that can’t finish says so and lets you try again.",
      "Old work no longer shows as still running after a break.",
    ],
  },
  "2.8.1": {
    better: [
      "On Android, an alert’s own buttons are now “I’ll do it” and “Retry” first. “Skip this person” comes last, as in the app.",
      "The way to “Pair a phone” is now described so that it fits every app.",
    ],
    fixed: [
      "QueFix on Timed no longer sounds like a fault while it waits for its next scan. When TabGod says how often it scans, you also see when the next one is due.",
      "Settings now also says that you get an alert when a profile is near the front of its queue.",
      "A PC that is turned off after its run has finished no longer shows as stopped in the middle of it.",
      "An alert that came while the app was in the background is there when you come back.",
    ],
  },
  "2.9.0": {
    new: [
      "“Report a problem” in Settings, About. It says in plain words what is wrong and what to try. You see the whole text before you send it. It also works with every PC off.",
      "After your first PC, you can send a test alert at once to see that alerts arrive.",
    ],
    better: [
      "Alerts from your own PCs always come first. A friend’s PCs on the same phone can no longer take their place.",
      "“Is this the form’s email?” now has a plain yes and no to answer with.",
      "Where a PC can’t send alerts here, “Why?” says the reason and what to do. In Paired PCs each app has one button, Manage.",
      "On Android, “Alerts are blocked” now also names the switch in the phone’s own settings.",
    ],
    fixed: [
      "While this device is offline, your PCs are no longer said to have stopped answering.",
      "An alert offers “Open this task” only while the task is still there. After that, the button names the PC.",
    ],
  },
  "2.9.1": {
    fixed: ["Every row in a list now lines up, also beside a long name: what a PC needs and the time left always stand at the right."],
  },
  "2.9.2": {
    better: ["Let Me Know is now at letmeknowapp.pages.dev. Where you have it already, it carries on as before."],
  },
  "2.10.0": {
    new: ["QueFix with two or more links for each profile: every link has its own list, the shortest queue first. Or show all in one list, or only one link."],
    better: ["QueFix shows up to 300 windows. It was 100."],
  },
  "2.10.1": {
    better: ["The list stays where you left it when an update reloads the app."],
    fixed: ["A new version now opens by itself. It waits while you are typing, pairing or answering."],
  },
};

const num = (v) => String(v).split(".").map((n) => parseInt(n, 10) || 0);

// Versions compared as numbers: 2.10.0 is newer than 2.9.0.
export function compareVersions(a, b) {
  const x = num(a);
  const y = num(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

// The points of some versions (newest first) under New, Better and Fixed: at most MAX_POINTS in all, then a count.
function grouped(versions, notes) {
  let room = MAX_POINTS;
  let more = 0;
  const groups = [];
  for (const [id, title] of GROUPS) {
    const all = versions.flatMap((v) => notes[v][id] || []);
    const points = all.slice(0, room);
    room -= points.length;
    more += all.length - points.length;
    if (points.length) groups.push({ title, points });
  }
  return { groups, more };
}

// What to show on this open: null (nothing, and nothing to store unless `store` is set), or the card's content.
// `seen` is the last version shown ("" on a first open); `store` is the version to remember afterwards, or null.
export function plan(seen, current, notes = WHATS_NEW) {
  if (!seen) return { show: null, store: current }; // first open: remember it, show nothing
  if (compareVersions(seen, current) >= 0) return { show: null, store: null };
  const versions = Object.keys(notes)
    .filter((v) => compareVersions(v, seen) > 0 && compareVersions(v, current) <= 0)
    .sort((a, b) => compareVersions(b, a));
  const g = grouped(versions, notes);
  return { show: g.groups.length ? { version: current, ...g } : null, store: current };
}

// The card opened by hand: the running version's points, or the newest there are before it. null when there are none.
export function again(current, notes = WHATS_NEW) {
  const v = Object.keys(notes).filter((x) => compareVersions(x, current) <= 0).sort((a, b) => compareVersions(b, a))[0];
  return v ? { version: v, ...grouped([v], notes) } : null;
}

export function moreText(n) {
  return n > 0 ? `…and ${n} smaller change${n === 1 ? "" : "s"}` : "";
}
