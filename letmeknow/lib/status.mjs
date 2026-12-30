// Pure helpers: reading a PC's /v1/status, the time-left words, pairing text. No DOM, so node --test covers them.

const APPS = ["smu", "tabgod", "anyphone"];
export const APP_NAMES = { smu: "Sign Me Up", tabgod: "TabGod", anyphone: "AnyPhone" };

// Which app a PC's address belongs to when nothing else says: each app has its own port through `tailscale serve`
// (PROTOCOL.md): TabGod 8443, AnyPhone 8444, SMU the plain https address.
export function appFromUrl(url) {
  const port = (/:(\d+)\/?$/.exec(typeof url === "string" ? url : "") || [])[1];
  return port === "8443" ? "tabgod" : port === "8444" ? "anyphone" : "smu";
}

function str(v, max) {
  if (typeof v !== "string") return "";
  const s = v.replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

function count(v) {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

// (a figure no run takes, over ten years, is no figure: it would be past the last date there is)
const seconds = (v) => (count(v) > 10 * 366 * 86_400 ? null : count(v));

function when(v) {
  if (typeof v !== "string" || !v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

// A second guard after the PC's own: email addresses and IP addresses never reach the screen.
export function scrub(s) {
  return s
    .replace(/[^\s@<>()"',;]+@[^\s@<>()"',;]+\.[a-z]{2,}/gi, "[email]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[address]")
    .replace(/\b(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}\b/gi, "[address]");
}

// Sign Me Up's own messages call it SMU and It Wasn't Me IWM: people read the full names. Not inside a file name, an
// address or a longer word, and not in `names` (a task or a PC someone called that). (No lookbehind: iOS before 16.4
// can't read it. The worker has the same, sw.js.)
export function fullNames(s, names = []) {
  const keep = names.filter((n) => n && /SMU|IWM/.test(n)).sort((a, b) => b.length - a.length);
  const parts = keep.length ? s.split(new RegExp(`(${keep.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`)) : [s];
  return parts.map((part, i) => (i % 2 ? part : part
    .replace(/\b([Aa])n SMU\b/g, "$1 SMU")
    .replace(/(^|[^\w./\\-])(SMU|IWM)(?![\w/\\-]|\.\w)/g, (m, before, app) => before + (app === "SMU" ? "Sign Me Up" : "It Wasn't Me")))).join("");
}

// A PC's sentence as it is shown: masked, with full names, and cut to `max`.
const text = (v, max, names) => str(typeof v === "string" ? fullNames(scrub(v.replace(/\s+/g, " ").trim()), names) : "", max);

const RESULTS = ["failed", "skipped"];

// What the phone can answer a PC's question with (PROTOCOL.md, Answers), in the order the buttons show.
export const ANSWERS = ["skip", "do_it", "retry"];
const QUESTION_ID = /^q_[0-9A-Za-z_-]{4,40}$/;

// A question the phone can answer: { id, answers, labels? } with only the known answers, each once, in the PC's order;
// null when there is none or no answer is left.
export function normalizeQuestion(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !QUESTION_ID.test(raw.id)) return null;
  const answers = [...new Set(Array.isArray(raw.answers) ? raw.answers : [])].filter((a) => ANSWERS.includes(a));
  if (!answers.length) return null;
  // A PC may name its own buttons ("labels": { "do_it": "I'll do this step" }): shown as it says, up to 40 characters.
  const labels = {};
  if (raw.labels && typeof raw.labels === "object" && !Array.isArray(raw.labels)) {
    for (const a of answers) if (typeof raw.labels[a] === "string" && text(raw.labels[a], 40)) labels[a] = text(raw.labels[a], 40);
  }
  return Object.keys(labels).length ? { id: raw.id, answers, labels } : { id: raw.id, answers };
}

// The optional `detail` of a task (PROTOCOL.md): null when missing or unusable; at most 5 recent problems, newest first.
export function normalizeDetail(raw, names = []) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const recent = (Array.isArray(raw.recent) ? raw.recent : [])
    .filter((x) => x && typeof x === "object")
    .map((x) => ({ at: when(x.at), result: RESULTS.includes(x.result) ? x.result : "failed", reason: text(x.reason, 200, names) }))
    .filter((x) => x.reason || x.at != null)
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
    .slice(0, 5);
  return {
    kind: /^[a-z_]{1,24}$/.test(raw.kind || "") ? raw.kind : "",
    step: text(raw.step, 80, names),
    page: text(raw.page, 80, names),
    since: when(raw.since),
    whatToDo: text(raw.what_to_do, 240, names),
    recent,
    question: normalizeQuestion(raw.question),
  };
}

// A status answer as the app uses it. Anything missing or odd becomes null/""/false; unknown fields are dropped.
export function normalizeStatus(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const d = r.device && typeof r.device === "object" ? r.device : {};
  const ids = new Set();
  const tasks = (Array.isArray(r.tasks) ? r.tasks : [])
    .filter((t) => t && typeof t === "object")
    .map((t, i) => {
      const names = [str(t.name, 80), str(d.name, 40)];
      const reason = text(t.needs_you_reason, 300, names);
      let id = str(String(t.id ?? i), 64) || String(i);
      while (ids.has(id)) id += `~${i}`; // two tasks with one id would show, and open, as one
      ids.add(id);
      return {
        perPersonSeconds: seconds(t.per_person_seconds),
        gapSeconds: seconds(t.gap_seconds),
        detail: normalizeDetail(t.detail, names),
        id,
        name: str(t.name, 80) || "Task",
        done: count(t.done),
        failed: count(t.failed),
        left: count(t.left),
        running: t.running === true,
        needsYou: t.needs_you === true || (t.needs_you == null && reason !== ""),
        reason,
        learned: t.learned === true ? true : t.learned === false ? false : null,
        etaSeconds: seconds(t.eta_seconds),
        etaAt: when(t.eta_at),
      };
    });
  const app = APPS.includes(r.app) ? r.app : null;
  return {
    app,
    device: { name: str(d.name, 40), id: str(d.id, 64), active: d.active === true },
    tasks,
    quefix: app === "tabgod" ? normalizeQuefix(r.quefix) : null,
    // 1.2, all optional: the PC's alert key ("" = none; null when it doesn't say), its alert identity, and whether
    // its went-quiet line to the watch service is up.
    vapid: typeof r.vapid_public_key === "string" ? str(r.vapid_public_key, 200) : null,
    identity: normalizeIdentity(r.identity),
    watch: WATCH.includes(r.watch) ? r.watch : null,
  };
}

const WATCH = ["ready", "watching", "refused", "off"];

// The PC's alert identity (PROTOCOL.md 1.2): { keyId, share, managed, others }, or null when missing or odd.
export function normalizeIdentity(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.key_id !== "string" || !/^[0-9a-f]{16}$/.test(raw.key_id)) return null;
  return { keyId: raw.key_id, share: raw.share === true, managed: raw.managed === true, others: count(raw.others) ?? 0 };
}

// ---------- QueFix (TabGod's window order, PROTOCOL.md) ----------

export const QUEFIX_TASK = "quefix"; // its id in TabGod's tasks and alerts

const DAY_S = 24 * 3600; // the longest wait TabGod's Timed can be set to

// The most rows TabGod sends: 300, and 100 before 3.1.3. A list of that length may be cut, so how many windows showed no number isn't known.
const ROWS_MAX = 300, ROWS_MAX_OLD = 100;

// With two links or more for each profile every link is a queue of its own: { link, windows, unread } by number, `unread` being its
// windows that showed no number (null where the list was cut). Windows of no known link come last, as link 0. null when there is one queue.
function quefixLinks(raw, rows, cut) {
  const read = new Map(), all = new Map();
  for (const r of rows) read.set(r.link, (read.get(r.link) || 0) + 1);
  for (const x of Array.isArray(raw) ? raw : []) if (x && typeof x === "object" && count(x.link)) all.set(count(x.link), count(x.windows) ?? 0);
  for (const [link, n] of read) all.set(link, Math.max(n, all.get(link) ?? 0));
  const links = [...all].filter(([, windows]) => windows).sort(([a], [b]) => (a || Infinity) - (b || Infinity))
    .map(([link, windows]) => ({ link, windows, unread: cut ? null : windows - (read.get(link) || 0) }));
  return links.filter((x) => x.link).length > 1 && rows.some((r) => r.link) ? links : null;
}

// TabGod's optional `quefix`: null when missing or unusable. Rows sure first, then by rank, at most ROWS_MAX; names masked again here and
// "Window <rank>" when blank; at most 5 out-of-order pairs.
export function normalizeQuefix(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rows = (Array.isArray(raw.rows) ? raw.rows : [])
    .filter((x) => x && typeof x === "object")
    .map((x, i) => {
      const rank = count(x.rank) || i + 1;
      return {
        rank,
        name: text(x.name, 80) || `Window ${rank}`,
        position: text(x.position, 16),
        bar: x.bar === true,
        sure: x.sure !== false,
        near: x.near === true,
        desktop: count(x.desktop),
        link: count(x.link) || 0,
      };
    })
    // TabGod's own order: sure readings first, then by rank, so an unsure "1" never sits at the top as the
    // shortest queue. Sorting by rank alone moved unsure rows back between sure ones, out of number order.
    .sort((a, b) => (a.sure === b.sure ? 0 : a.sure ? -1 : 1) || a.rank - b.rank)
    .slice(0, ROWS_MAX);
  const sent = (Array.isArray(raw.out_of_order) ? raw.out_of_order : [])
    .filter((x) => x && typeof x === "object")
    .map((x) => ({ first: text(String(x.first ?? ""), 80), then: text(String(x.then ?? ""), 80) }))
    .filter((x) => x.first && x.then)
    .slice(0, 5);
  // Each window under the name it has in the list. `first` is always the one closer to the front (TabGod's
  // windows_out_of_order): a pair that says otherwise than the rows would have a person sort the wrong way, and is only counted.
  const pairs = sent.map((x) => ({ a: pairRow(rows, x.first), b: pairRow(rows, x.then), ...x }))
    .filter(({ a, b }) => !a || !b || !a.sure || !b.sure || a.rank < b.rank)
    .map(({ a, b, first, then }) => ({ first: a?.name || first, then: b?.name || then }));
  const out = Math.max(count(raw.out_of_order_count) ?? 0, sent.length);
  const windows = Math.max(count(raw.windows) ?? 0, rows.length);
  const cut = windows > rows.length && (rows.length === ROWS_MAX || (rows.length === ROWS_MAX_OLD && !rows.some((r) => r.link)));
  // TabGod judges the order by the readings it is sure of: with fewer than two of them there is no order to speak of,
  // though it answers "in order" (it found nothing wrong).
  const order = out || raw.in_order === false ? "out" : rows.filter((r) => r.sure).length > 1 ? "in" : "unknown";
  const every = raw.every_seconds;
  return {
    live: raw.live === true,
    // Seconds from one scan to the next: 0 without a break, 5 to 86400 on Timed; null when TabGod doesn't say.
    every: raw.live === true && Number.isInteger(every) && (every === 0 || (every >= 5 && every <= DAY_S)) ? every : null,
    scannedAt: when(raw.scanned_at),
    windows,
    cut,
    numberless: cut ? 0 : windows - rows.length, // windows that showed no queue number
    links: quefixLinks(raw.links, rows, cut),
    desktops: count(raw.desktops),
    order,
    outOfOrderCount: out,
    outOfOrder: pairs,
    nearCount: Math.max(count(raw.near_count) ?? 0, rows.filter((r) => r.near).length),
    unsure: rows.filter((r) => !r.sure).length,
    rows,
  };
}

// ---------- How old a QueFix reading is, and whether it is live ----------

// A scan's time is the PC's clock. `last_seen` of this device in GET /v1/devices is that same clock at the moment of the
// call, so the two together say how far the clocks are apart, whichever one is wrong: { off } in ms, the PC's less this
// device's. Without it (an older or failing app) the clocks are taken as right, but a scan can't be still to come.
export function clockOff(lastSeen, askedAt, answeredAt, scannedAt = null) {
  const seen = when(lastSeen);
  if (seen != null) {
    const off = seen + 500 - (askedAt + answeredAt) / 2; // (whole seconds, cut)
    return Math.abs(off) < 1500 ? 0 : off;
  }
  return Math.max(0, (scannedAt ?? 0) - answeredAt);
}

// ms since the scan ended; null while it isn't known.
export function scanAge(q, off, now) {
  return q.scannedAt == null || off == null ? null : Math.max(0, now + off - q.scannedAt);
}

// TabGod scans without a break, or every N seconds (60 when nothing else was picked), and a scan of 100 windows takes about
// 15 s. The time from one scan to the next is seen here from the scans' own times; `gaps` are the last two. A longer one
// (a long Timed wait, a PC that slept, this app closed meanwhile) says that what was seen before may hold no more.
const LIVE_MS = 90_000, GAP_MAX_MS = 10 * 60_000;
export function scanGaps(gaps, was, scannedAt) {
  const gap = was != null && scannedAt != null ? scannedAt - was : 0;
  return gap > GAP_MAX_MS ? [] : gap > 0 ? [...gaps, gap].slice(-2) : gaps;
}
export const liveLimit = (gaps = []) => (gaps.length ? Math.max(LIVE_MS, 1.5 * Math.min(...gaps) + 30_000) : LIVE_MS);

// On Timed a scan ends this long after its time at the latest: the scan itself, and the way to this device.
const SCAN_MS = 2 * 60_000;
// Until when a reading counts as live, and from when on the next one is missing (ages in ms). TabGod's `live` is true only
// while it plans more scans, so where it doesn't say how far apart they are, an older reading waits for the next one: a day at
// most, or less where scans were seen to come more often.
function limits(q, gaps) {
  if (q.every) {
    const late = q.every * 1000 + SCAN_MS;
    return { live: q.every * 1000 <= GAP_MAX_MS ? late : LIVE_MS, late };
  }
  const live = liveLimit(gaps);
  return { live, late: q.every === 0 || (gaps && gaps.length) ? live : DAY_S * 1000 + SCAN_MS };
}

// { live, waiting, old, text, due }. live: the PC answers, live mode is on there and the reading is as new as its scans come.
// waiting: it is older than that, and the next scan is still to come (`due`: in how many ms, below 0 when that is past; null
// when it isn't known). old: what is shown may no longer be so (a scan made by hand has its age beside it, and is not old while
// the PC answers). failing: TabGod says that its scans fail.
export function quefixState(q, { answers, off, gaps, now, failing = false }) {
  const age = scanAge(q, off, now), limit = limits(q, gaps);
  const live = q.live && answers && (q.scannedAt == null || (age != null && age < limit.live));
  const waiting = q.live && answers && !failing && !live && age != null && age < limit.late;
  const known = q.scannedAt == null || age != null;
  const text = live ? (age == null ? "Live" : `Live · scanned ${agoText(age)}`) : age != null ? `Last reading ${agoText(age)}`
    : known ? "Not live" : "Checking…";
  return { live, waiting, old: known && !live && !waiting && (q.live || !answers), text, due: q.every && age != null ? q.every * 1000 - age : null };
}

// Why a reading isn't live although live mode is on and the PC answers; "" when there is nothing to say.
export function quefixWaits(q, st, device) {
  if (st.waiting) {
    if (st.due == null) return `TabGod on ${device} scans again by itself. On Timed, that is once the set time is up.`;
    return st.due < 60_000 ? "QueFix is on Timed. The next scan is due about now." : `QueFix is on Timed. The next scan is due in about ${leftText(st.due / 1000)}.`;
  }
  if (st.live || !st.old) return ""; // (a scan made by hand: its age says it all)
  if (st.due != null) return `QueFix is on Timed. The next scan was due ${leftText(-st.due / 1000)} ago, but ${device} has no newer reading.`;
  if (q.every === 0) return `Live is on in TabGod, but ${device} has no newer reading.`;
  return `${device} has no newer reading, though its scans came more often before. If QueFix isn’t on a longer Timed now, look at it there.`;
}

// What a card and the list say of a reading, each { text, look, part }: near the front, the order, and
// what isn't sure; part is where QueFix's page has it.
export function quefixTags(q) {
  const tags = [];
  if (q.nearCount) tags.push({ text: `${q.nearCount} near front`, look: "near", part: "near-h" });
  if (q.order === "out") tags.push({ text: `${q.outOfOrderCount || "Some"} out of order`, look: "warn", part: "out-h" });
  if (q.order === "in") tags.push({ text: "All in order", look: "ok" });
  if (!q.rows.length) tags.push({ text: q.windows ? "No number read" : "No queue window", look: "" });
  if (q.unsure) tags.push({ text: `${q.unsure} not sure`, look: "", part: " unsure" });
  return tags;
}

const windowsText = (n) => `${n} ${n === 1 ? "window" : "windows"}`;

// "QueFix live · 24 windows".
export const quefixLine = (q, live) => `QueFix${live ? " live" : ""} · ${windowsText(q.windows)}`;

// "24 windows on 3 desktops · 4 without a number".
export function quefixSum(q) {
  const on = q.desktops ? ` on ${q.desktops} ${q.desktops === 1 ? "desktop" : "desktops"}` : "";
  return `${windowsText(q.windows)}${on}${q.numberless ? ` · ${q.numberless} without a number` : ""}`;
}

// A link's name, and what stands beside it: "Link 1", "30 windows · 1 not read".
export const linkName = (x) => (x.link ? `Link ${x.link}` : "Other windows");
export const linkSum = (x) => `${windowsText(x.windows)}${x.unread ? ` · ${x.unread} not read` : ""}`;
// A row's name in its own link's list: "7 · link 2" is "7" there.
export const nameInLink = (r) => (r.link && r.name.endsWith(` · link ${r.link}`) ? r.name.slice(0, -` · link ${r.link}`.length) : r.name);

// How the list is sorted, as TabGod's page has it: bars and numbers can stand in one list.
export function quefixSort(q) {
  const bars = q.rows.filter((r) => r.bar || /%$/.test(r.position)).length;
  return bars && bars === q.rows.length ? "Fullest first" : bars ? "Closest first" : "Shortest first";
}

// A profile as TabGod's page names it: a bare number is a profile's, never a place in a queue.
export const profileWord = (name) => (/^\d+(?: · link \d+)?$/.test(name) ? `Profile ${name}` : name);

// The profile number in a QueFix name: "Milo (10)" -> "10", "10" -> "10"; "" when there isn't one.
export function profileNumber(name) {
  const m = /^\s*(\d+)\s*$/.exec(name) || /\((\d+)\)\s*$/.exec(name);
  return m ? m[1] : "";
}

// The row a name in an out-of-order pair is about: the one of that name, else the one of that profile number ("7" for
// "Ava (7)"). None when several rows have it: which one is meant isn't known.
function pairRow(rows, name) {
  const same = rows.filter((r) => r.name === name), n = profileNumber(name);
  const found = same.length || !n ? same : rows.filter((r) => profileNumber(r.name) === n);
  return found.length === 1 ? found[0] : null;
}

export const outOfOrderRows = (q) => new Set(q.outOfOrder.flatMap((p) => [pairRow(q.rows, p.first), pairRow(q.rows, p.then)]).filter(Boolean));

// "Profile 7 should come before Profile 3", as TabGod's page says it (its shared/quefix.ts, outOfOrderText).
export const pairText = (p) => `${profileWord(p.first)} should come before ${profileWord(p.then)}`;

// What to do about it, as TabGod's page says it: live scans never move a window, "Sort now" does.
export function sortText(q, device) {
  return q.live ? `Live doesn’t move windows: on ${device}, stop it, then press Sort now.` : `On ${device}, open QueFix in TabGod and press Sort now.`;
}

// Tasks in the order they are shown: needs you, running, with people left, then finished ones.
export function sortTasks(tasks) {
  const rank = (t) => (t.needsYou ? 0 : t.running ? 1 : t.left ? 2 : 3);
  return [...tasks].sort((a, b) => rank(a) - rank(b));
}

export function needsYouCount(statuses) {
  let n = 0;
  for (const s of statuses) if (s) for (const t of s.tasks) if (t.needsYou) n++;
  return n;
}

// "under a minute", "52 min", "1 h", "1 h 20 min" (the same words as SMU's own task page).
export function leftText(secs) {
  if (secs < 60) return "under a minute";
  const mins = Math.max(1, Math.round(secs / 60));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60), m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

// A date or time in words. The formatters are slow to make (a third of a millisecond each on a PC, several on a phone) and
// the list fills its times in every second, so each kind is kept, for a minute at most: one that is kept keeps the time
// zone it was made in, and the phone may come into another.
const formats = new Map();
let formatsOf = 0; // the minute they were made in
function dateText(ms, timeZone, opts) {
  const minute = Math.floor(Date.now() / 60_000);
  if (minute !== formatsOf) formats.clear();
  formatsOf = minute;
  const key = JSON.stringify([timeZone, opts]);
  if (!formats.has(key)) formats.set(key, new Intl.DateTimeFormat("en-GB", { timeZone, ...opts }));
  return formats.get(key).format(new Date(ms));
}

export function clockText(ms, timeZone) {
  return dateText(ms, timeZone, { hour: "2-digit", minute: "2-digit", hour12: false });
}

const CLOCKS_AGREE_S = 60;

// Seconds left now. While a run is on, counted down from eta_at (or from eta_seconds at fetch time); otherwise the
// PC's own figure, which doesn't move while nothing runs.
export function secondsLeft(task, now, fetchedAt) {
  if (task.running) {
    const at = task.etaAt == null ? null : Math.max(0, Math.round((task.etaAt - now) / 1000));
    const count = task.etaSeconds == null || !(fetchedAt > 0) ? null : Math.max(0, task.etaSeconds - Math.round((now - fetchedAt) / 1000));
    // eta_at is the PC's clock and `now` this device's: when the two figures don't agree, one of the clocks is wrong,
    // and eta_seconds needs neither.
    if (at !== null && count !== null) return Math.abs((task.etaAt - fetchedAt) / 1000 - task.etaSeconds) > CLOCKS_AGREE_S ? count : at;
    if (at !== null) return at;
    if (count !== null) return count;
    return null;
  }
  return task.etaSeconds;
}

// When something is done: "06:02", with its day when that isn't today ("Sun 06:02"), with the date from a week away on.
export function finishText(ms, now, timeZone) {
  const say = (o, t) => dateText(t, timeZone, o);
  const day = (t) => say({ year: "numeric", month: "numeric", day: "numeric" }, t);
  if (day(ms) === day(now)) return clockText(ms, timeZone);
  return `${say(ms - now < 6 * 24 * 3600_000 ? { weekday: "short" } : { day: "numeric", month: "short" }, ms)} ${clockText(ms, timeZone)}`;
}

// The task's time line: "about 52 min left · done by 00:41" while it runs, "about 1 h 10 min left" otherwise,
// "learning the form" before it is learned, "" when nobody is left or there is nothing to go on.
export function timeLine(task, now, fetchedAt, timeZone) {
  if (task.left === 0) return "";
  if (task.learned === false) return "learning the form";
  const secs = secondsLeft(task, now, fetchedAt);
  if (secs == null) return "";
  let s = `about ${leftText(secs)} left`;
  if (task.running) s += ` · done by ${finishText(now + secs * 1000, now, timeZone)}`;
  return s;
}

// The time part of an Active row: { left: "43 min" | "learning the form" | "", by: "by 01:08" | "" }.
const OLD_MS = 60_000;
export function rowTime(task, now, fetchedAt, timeZone) {
  if (task.left === 0) return { left: "", by: "" };
  if (task.learned === false) return { left: "learning the form", by: "" };
  const secs = secondsLeft(task, now, fetchedAt);
  // Counted down to nothing on a PC's old word: when it is done isn't known, and "by now" would move on for ever.
  if (secs == null || (secs === 0 && task.running && now - fetchedAt > OLD_MS)) return { left: "", by: "" };
  return { left: leftText(secs), by: task.running ? `by ${finishText(now + secs * 1000, now, timeZone)}` : "" };
}

const byName = (a, b) => a.localeCompare(b, "en", { sensitivity: "base", numeric: true });

// ---------- The home screen: one card per PC ----------

// "Can't reach Office PC · last known 3 min ago", or "· no answer yet" when it never answered.
export function reachText(device, okAt, now) {
  return `Can't reach ${device || "the PC"} · ${okAt ? `last known ${agoText(now - okAt)}` : "no answer yet"}`;
}

const APP_ORDER = (app) => (APPS.includes(app) ? APPS.indexOf(app) : APPS.length);

// A run was going in an app's last answer: a running task, one waiting for the owner, or the PC saying a run is on.
export function midRun(status) {
  return !!status && (status.device.active === true || status.tasks.some((t) => t.running || t.needsYou));
}

// A PC or app that doesn't answer is normal (off, asleep, on another network). It is a warning only when it stopped
// answering in the middle of a run, and the owner hasn't cleared that drop on this device. `cleared` is
// { [app key]: okAt }: a drop is known by its last answer, so the same drop stays cleared and a new one shows again.
export function dropped(e, cleared = {}) {
  return e.error === "offline" && !!e.okAt && midRun(e.status) && cleared[e.key] !== e.okAt;
}

// Whether alerts say that every run in an app's last answer has ended since: then a PC that doesn't answer was turned off after
// its work, not in the middle of it. `list`: the alerts kept on this device. One that was sent before that answer, and only came
// later, may be about an earlier run of the task. "Went quiet" is no end: nobody knows. An alert's `at` is the PC's clock, the
// answer's time this device's: a PC says both when a run should end and how long that is, which gives its clock.
const pcClock = (e) => {
  const t = e.status.tasks.find((x) => x.etaAt != null && x.etaSeconds != null);
  const off = t ? t.etaAt - t.etaSeconds * 1000 - e.okAt : 0;
  return Math.abs(off) < 60_000 ? 0 : off; // (the network's delay and rounding are no wrong clock)
};
export function endedSince(e, pc, list) {
  if (!pc || !e.status || !e.okAt) return false;
  const on = e.status.tasks.filter((t) => t.running || t.needsYou), off = pcClock(e);
  return on.length > 0 && on.every((t) => list.some((a) => a.app === e.app && a.pc === pc && a.task === t.id
    && ["finished", "failed", "stopped"].includes(a.kind) && a.reason !== "quiet" && Math.min(a.got, a.at ? a.at - off : a.got) > e.okAt));
}

// The cleared drops still worth keeping: a removed app's entry goes, and so does one whose app has answered since.
export function keepCleared(cleared, entries) {
  const out = {};
  for (const e of entries) if (cleared[e.key] != null && cleared[e.key] === e.okAt) out[e.key] = cleared[e.key];
  return out;
}

// One card per PC: the apps on one PC (SMU, TabGod, AnyPhone) share its id and name, so each card is one machine.
// entries: [{ key, app, pcId, device, status | null, error, fetchedAt, okAt, fresh, away }]; `fresh` false means the
// status is the one kept from before (the PC hasn't answered since the app opened). `away`: this device itself has no
// connection, so an app that dropped may well be running: "Offline" on its card, and no warning. `cleared`: see dropped().
// Each app on a PC: { key, app, state, rows, left, okAt, fresh }, state "ok" | "dropped" | "offline" | "token" |
// "error" | "connecting"; rows are its tasks that need you or run, needs you first, then least time left, then the
// ones still learning, by name. An app that stopped answering mid-run ("dropped") keeps its last known rows, marked
// stale; one that is simply offline shows none.
// Cards: needs you first, then stopped mid-run, then running (least time left first), then a problem, then
// checking, then idle, then offline; ties by name. A card's state: "needs" | "dropped" | "running" | "token" |
// "error" | "connecting" | "idle" | "offline" (every app on it offline, nothing going). g.drops lists its dropped
// apps as [key, okAt], for clearing.
export function buildGroups(entries, now, cleared = {}) {
  const groups = new Map();
  for (const e of entries) {
    const id = e.pcId ? `id:${e.pcId}` : `name:${(e.device || e.key).toLowerCase()}`;
    let g = groups.get(id);
    if (!g) groups.set(id, (g = { id, name: e.device, apps: [] }));
    const state = e.error === "token" ? "token" : e.error === "offline" ? (dropped(e, cleared) ? "dropped" : "offline")
      : e.error ? "error" : e.status ? (e.fresh === false ? "connecting" : "ok") : "connecting";
    const tasks = e.status && state !== "offline" ? e.status.tasks : [];
    const rows = tasks.filter((t) => t.needsYou || t.running).map((t) => {
      const secs = t.running && t.learned !== false ? secondsLeft(t, now, e.fetchedAt) : null;
      return { id: `${e.key}/${t.id}`, pcKey: e.key, app: e.app, device: e.device, task: t, secs, fetchedAt: e.fetchedAt,
        stale: state !== "ok", rank: t.needsYou ? 0 : secs != null ? 1 : 2 };
    });
    // TabGod's live mode is a task of its own there ("quefix"): on a card it is the QueFix line, not a row beside it.
    const isQf = (r) => e.app === "tabgod" && r.task.id === QUEFIX_TASK;
    const qfTask = rows.find(isQf) || null;
    if (qfTask) rows.splice(rows.indexOf(qfTask), 1);
    rows.sort((a, b) => a.rank - b.rank || (a.rank === 1 ? a.secs - b.secs : 0) || byName(a.task.name, b.task.name));
    const left = e.status ? e.status.tasks.reduce((n, t) => n + (t.left || 0), 0) : null;
    g.apps.push({ key: e.key, app: e.app, state, rows, qfTask, left, okAt: e.okAt || 0, fresh: e.fresh !== false, away: !!e.away,
      quefix: (state !== "offline" && e.status && e.status.quefix) || null });
  }
  const out = [];
  for (const g of groups.values()) {
    g.apps.sort((a, b) => APP_ORDER(a.app) - APP_ORDER(b.app) || byName(a.key, b.key));
    // What a dropped app, or one that no longer knows this device, last said is not what it does now: its rows don't
    // make the card need you or run.
    const rows = g.apps.filter((a) => a.state !== "dropped" && a.state !== "token").flatMap((a) => (a.qfTask ? [...a.rows, a.qfTask] : a.rows));
    g.needs = rows.filter((r) => r.task.needsYou).length;
    g.running = rows.filter((r) => r.task.running).length;
    const timed = rows.filter((r) => r.secs != null).map((r) => r.secs);
    g.minSecs = timed.length ? Math.min(...timed) : null;
    g.drops = g.apps.filter((a) => a.state === "dropped" && !a.away).map((a) => [a.key, a.okAt]);
    const states = g.apps.map((a) => (a.state === "dropped" && a.away ? "offline" : a.state));
    const problem = ["token", "error"].find((s) => states.includes(s));
    g.state = g.needs ? "needs" : g.drops.length ? "dropped" : g.running && states.includes("ok") ? "running"
      : problem || (states.includes("connecting") ? "connecting" : states.every((s) => s === "offline") ? "offline" : "idle");
    out.push(g);
  }
  const rank = { needs: 0, dropped: 1, running: 2, token: 3, error: 4, connecting: 5, idle: 6, offline: 7 };
  out.sort((a, b) => rank[a.state] - rank[b.state]
    || (a.state === "running" ? (a.minSecs ?? Infinity) - (b.minSecs ?? Infinity) : 0)
    || byName(a.name || "", b.name || ""));
  return out;
}

export const GROUP_LABELS = { needs: "Needs you", dropped: "Stopped answering", running: "Running", offline: "Offline",
  token: "Not paired", error: "Error", connecting: "Checking…", idle: "Idle" };

// The line for an app with nothing to show as a row (and for one that stopped answering mid-run). `titled`: its PC's card
// says "Stopped answering" already.
export function appNote(a, device, now, titled = false) {
  const seen = a.okAt ? ` · last seen ${agoText(now - a.okAt)}` : "";
  if (a.state === "offline" || (a.state === "dropped" && a.away)) return `Offline${seen}`;
  if (a.state === "dropped" && titled) return `Last seen ${agoText(now - a.okAt)}`;
  if (a.state === "dropped") return `Stopped answering mid-run${seen}`;
  if (a.state === "error") {
    return `It answered with an error${a.okAt ? ` · last known ${agoText(now - a.okAt)}` : ""}`;
  }
  if (a.state === "token") return "No longer paired with this device";
  if (a.state === "connecting" && !a.okAt) return "Checking…";
  return a.left ? `Nothing running · ${a.left} left` : "Nothing running";
}

// ---------- The detail view ----------

// SMU's own wait reasons (smu_app.pyw wait_reason) and the kind each one means.
const SMU_REASONS = {
  "needs attention": "attention",
  "a question": "question",
  "is this the form's email?": "email_check",
  "watching you fill the form": "watching",
  "finish your own sign-up": "finish",
};

// What kind of wait this is: the PC's detail.kind when sent, else read from the reason. For SMU any other reason is
// IWM's notice; for TabGod every wait is a profile left open for the owner.
export function kindOf(app, task) {
  if (task.detail && task.detail.kind) return task.detail.kind;
  if (!task.needsYou) return "";
  if (app === "tabgod") return "stuck";
  if (app === "smu") return SMU_REASONS[task.reason.toLowerCase()] || (task.reason ? "iwm" : "attention");
  return "stuck";
}

// The same from an alert's body, "<task>: <reason>" (PROTOCOL.md, Push): null when it says none of them.
export function kindInAlert(app, body) {
  const s = String(body || "").toLowerCase();
  const hit = app === "smu" && Object.entries(SMU_REASONS).find(([reason]) => s === reason || s.endsWith(`: ${reason}`));
  return hit ? hit[1] : null;
}

export const KIND_TITLES = {
  attention: "Stuck on a step",
  question: "A question for you",
  email_check: "Checking the form's email",
  watching: "Waiting for you to fill the form",
  finish: "Your own sign-up to finish",
  iwm: "It Wasn't Me needs you",
  stuck: "Stuck on a step",
};

// "What to do", in plain words. The PC's own sentence wins; otherwise one for the app and the kind of wait.
export function whatToDo(app, task, device) {
  if (!task.needsYou) return "";
  if (task.detail && task.detail.whatToDo) return task.detail.whatToDo;
  const on = device || "the PC";
  if (app === "tabgod") return `Open TabGod on ${on}. The window was left for you on that profile.`;
  if (app !== "smu") return `Open ${APP_NAMES[app] || "the app"} on ${on} to see what it needs.`;
  switch (kindOf(app, task)) {
    case "attention":
      return `On ${on}, open Sign Me Up and press I'll do this step, then do the step yourself.`;
    case "question":
      return `Answer Sign Me Up's question on ${on}.`;
    case "email_check":
      return `On ${on}, open Sign Me Up and say whether this is the form's email.`;
    case "watching":
      return `On ${on}, fill the form yourself while Sign Me Up watches, then press Done.`;
    case "finish":
      return `On ${on}, finish your own sign-up in the browser, then press I've finished in Sign Me Up.`;
    case "iwm":
      return `Fix it in It Wasn't Me on ${on}; Sign Me Up carries on when It Wasn't Me moves on.`;
    default:
      return `Open Sign Me Up on ${on} to see what it needs.`;
  }
}

// "What's wrong": the headline and the facts that are known. Never empty for a task that needs the owner.
export function whatsWrong(app, task, now) {
  if (!task.needsYou) return null;
  const d = task.detail || {};
  const kind = kindOf(app, task);
  const facts = [];
  if (d.step) facts.push(["Step", d.step]);
  if (d.page) facts.push(["Page", d.page]);
  if (d.since != null) facts.push(["Waiting", now - d.since < 60_000 ? "under a minute" : leftText((now - d.since) / 1000)]);
  return { title: task.reason || KIND_TITLES[kind] || "It needs you", kind: KIND_TITLES[kind] || "", facts };
}

// "1 min 35 s", "45 s", "2 h 5 min": time per person.
export function perPersonText(secs) {
  if (secs == null) return "";
  if (secs < 60) return `${Math.max(1, Math.round(secs))} s`;
  if (secs < 3600) {
    const m = Math.floor(secs / 60), s = Math.round(secs % 60);
    return s ? `${m} min ${s} s` : `${m} min`;
  }
  return leftText(secs);
}

// "14:05" today, "31 Oct 14:05" on another day.
export function whenText(ms, now, timeZone) {
  const day = (t) => dateText(t, timeZone, { year: "numeric", month: "numeric", day: "numeric" });
  if (day(ms) === day(now)) return clockText(ms, timeZone);
  const d = dateText(ms, timeZone, { day: "numeric", month: "short" });
  return `${d} ${clockText(ms, timeZone)}`;
}

// The status line at the top of the detail view.
export function taskState(task) {
  if (task.needsYou) return "Needs you";
  if (task.running) return task.learned === false ? "Running · learning the form" : "Running";
  if (task.left === 0) return "Finished";
  return "Not running";
}

// "just now", "12 s ago", "3 min ago", "2 h ago".
export function agoText(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(m / 1440);
  return `${d} ${d === 1 ? "day" : "days"} ago`;
}

// Pairing codes as the PC makes them: Crockford base32, shown XXXX-XXXX. Typed codes forgive case, spaces, dashes
// and the letters that look like digits.
export function normalizeCode(text) {
  const s = String(text || "").toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (!/^[0-9A-HJKMNP-TV-Z]{8}$/.test(s)) return "";
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

// The code box as it is typed: XXXX-XXXX in capitals, with the cursor kept after the same letter it was after.
export function codeAsTyped(text, at) {
  const clean = (s) => s.toUpperCase().replace(/[^0-9A-Z]/g, "");
  const raw = clean(text).slice(0, 8);
  const before = Math.min(clean(text.slice(0, at)).length, raw.length);
  const value = raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
  return { value, caret: before > 4 || (before === 4 && at === text.length && raw.length > 4) ? before + 1 : before };
}

// A typed PC address as an https base URL. "my-pc" alone uses the tailnet of a PC paired before ("tail1234.ts.net").
// http is kept only for this computer itself (the test PC in dev/mock_pc.py).
export function normalizeAddress(text, knownSuffix = "") {
  const raw = String(text || "").trim();
  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\/?$/i.exec(raw);
  if (local) return `http://${local[1].toLowerCase()}${local[2] || ""}`;
  const s = raw.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
  if (!s) return "";
  const [host0, port] = s.split(":");
  let host = host0;
  if (!/^[a-z0-9.-]+$/.test(host) || (port !== undefined && !/^\d{1,5}$/.test(port))) return "";
  if (!host.includes(".") && knownSuffix) host = `${host}.${knownSuffix}`;
  if (!host.includes(".")) return "";
  return `https://${host}${port && port !== "443" ? `:${port}` : ""}`;
}

// The tailnet part of a paired PC's address: "https://my-pc.tail1234.ts.net" -> "tail1234.ts.net".
export function tailnetSuffix(url) {
  const m = /^https:\/\/[^./:]+\.([^/:]+\.ts\.net)(?::\d+)?$/i.exec(String(url || ""));
  return m ? m[1].toLowerCase() : "";
}

// The QR code's text: {"lmk":1,"app","url","pc","name","code"}. null when it isn't a Let Me Know code.
export function parsePairing(text) {
  let o;
  try {
    o = JSON.parse(String(text || "").trim());
  } catch {
    return null;
  }
  if (!o || typeof o !== "object" || o.lmk !== 1) return null;
  const url = normalizeAddress(o.url);
  const code = normalizeCode(o.code);
  if (!url || !code) return null;
  return { app: APPS.includes(o.app) ? o.app : null, url, pc: str(o.pc, 64), name: str(o.name, 40), code };
}

// A default name for this device: iPadOS says "Macintosh" but has touch.
export function guessDeviceName(ua = "", touchPoints = 0) {
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) return "iPad";
  if (/Android/.test(ua)) return "Android phone";
  return "This device";
}

// base64url (VAPID public key) -> bytes, for pushManager.subscribe.
export function b64urlToBytes(s) {
  const t = String(s);
  const b64 = t.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((t.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
