// The "What's new in Let Me Know" card: shown once, on the first open of a new version after an update.
export const KEY = "lmk.whatsNewSeen";
export const MAX_POINTS = 8;

// Plain-English points per version, newest release last. Add the entry for a version when you release it:
// a test fails when the current version has none.
export const WHATS_NEW = {
  "2.7.2": [
    "When you tap Update, a card now says \u201CUpdating Let Me Know\u201D, with the new version number and a moving bar, until the app reopens by itself.",
    "The first time you open a new version, a \u201CWhat\u2019s new\u201D card lists the changes in plain words. Tap Got it, or press Esc, to close it.",
    "The card shows once per version, never on a first install, and you can use the app behind it.",
  ],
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

// What to show on this open: null (nothing, and nothing to store unless `store` is set), or the card's content.
// `seen` is the last version shown ("" on a first open); `store` is the version to remember afterwards, or null.
export function plan(seen, current, notes = WHATS_NEW) {
  if (!seen) return { show: null, store: current }; // first open: remember it, show nothing
  if (compareVersions(seen, current) >= 0) return { show: null, store: null };
  const versions = Object.keys(notes)
    .filter((v) => compareVersions(v, seen) > 0 && compareVersions(v, current) <= 0)
    .sort((a, b) => compareVersions(b, a));
  const all = versions.flatMap((v) => notes[v]);
  if (!all.length) return { show: null, store: current };
  const points = all.slice(0, MAX_POINTS);
  const more = all.length - points.length;
  return { show: { version: current, points, more }, store: current };
}

export function moreText(n) {
  return n > 0 ? `\u2026and ${n} smaller change${n === 1 ? "" : "s"}` : "";
}
