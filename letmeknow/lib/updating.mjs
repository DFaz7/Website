// The "Updating Let Me Know" card shown after Update is tapped, until the page reloads.
export const SLOW_MS = 10_000;

export const TEXT = {
  heading: "Updating Let Me Know",
  status: "Installing the update\u2026",
  slow: "Still updating. Close and reopen Let Me Know if this stays.",
  footer: "Let Me Know opens again by itself.",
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

// What the status line says: the normal one, or the slow note once the wait has passed SLOW_MS.
export function statusText(elapsedMs) {
  return elapsedMs >= SLOW_MS ? TEXT.slow : TEXT.status;
}
