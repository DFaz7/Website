// Screens as history entries: what each entry holds, and which screen an entry brings back (on the phone's back
// gesture or button, or forward). Pure, so node --test covers it.

// The history state for a screen: { lmk: "add" | "settings" | "alerts" }, { lmk: "detail", key, taskId, view } or
// { lmk: "alert", id } (one alert's page).
export function entryFor(screen, args = {}) {
  if (screen === "alert") return { lmk: "alert", id: String(args.id || "") };
  if (screen === "detail") {
    return { lmk: "detail", key: String(args.key || ""), taskId: String(args.taskId || ""), view: args.view === "quefix" ? "quefix" : "task" };
  }
  return screen === "add" || screen === "settings" || screen === "alerts" ? { lmk: screen } : null;
}

// The screen an entry names: { screen: "home" | "add" | "settings" | "alerts" },
// { screen: "detail", key, taskId, view } or { screen: "alert", id }. A detail for a PC that is no longer paired, or anything unknown, is home.
export function screenFor(entry, pcKeys) {
  const s = entry && typeof entry === "object" ? entry : {};
  if (s.lmk === "detail" && typeof s.key === "string" && pcKeys.includes(s.key)) {
    return { screen: "detail", key: s.key, taskId: typeof s.taskId === "string" ? s.taskId : "", view: s.view === "quefix" ? "quefix" : "task" };
  }
  if (s.lmk === "alert" && typeof s.id === "string" && s.id) return { screen: "alert", id: s.id };
  if (s.lmk === "add" || s.lmk === "settings" || s.lmk === "alerts") return { screen: s.lmk };
  return { screen: "home" };
}

// Whether showing `next` replaces the current entry rather than adding one: the same screen again (a rescan, a
// refresh of the same detail).
export function sameEntry(current, next) {
  if (!current || !next || current.lmk !== next.lmk) return false;
  if (next.lmk === "alert") return current.id === next.id;
  if (next.lmk !== "detail") return true;
  return current.key === next.key && current.taskId === next.taskId && current.view === next.view;
}
