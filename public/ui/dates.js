// Member-facing days are Pacific time (the fund is Pitzer, California): greeting, "Tomorrow", "in 2 days",
// "3h ago" fallbacks. Market dates (quotes, editions, ledger limits) stay New York: see lib/metrics marketDate.
// Server twin: lib/pacific.js. Everything here takes an optional `now` so it can be tested.
export const PT = "America/Los_Angeles";

const parts = (d, opts) => Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: PT, ...opts }).formatToParts(d).map((p) => [p.type, p.value]));

// Calendar day in Pacific time, "YYYY-MM-DD".
export const ptDay = (d = new Date()) => { const p = parts(d, { year: "numeric", month: "2-digit", day: "2-digit" }); return `${p.year}-${p.month}-${p.day}`; };
// Hour 0-23 in Pacific time.
export const ptHour = (d = new Date()) => Number(parts(d, { hour: "2-digit", hour12: false }).hour) % 24;

export function greetingFor(d = new Date()) {
  const h = ptHour(d);
  return h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

// Whole calendar days from today (Pacific) to the date `iso` ("YYYY-MM-DD"); negative = past.
export const daysFromToday = (iso, now = new Date()) => Math.round((Date.parse(`${String(iso).slice(0, 10)}T12:00:00Z`) - Date.parse(`${ptDay(now)}T12:00:00Z`)) / 864e5);

// "Today", "Tomorrow", "in 3 days", "Yesterday", "3 days ago".
export function relDay(iso, now = new Date()) {
  const n = daysFromToday(iso, now);
  return n === 0 ? "Today" : n === 1 ? "Tomorrow" : n === -1 ? "Yesterday" : n > 1 ? `in ${n} days` : `${-n} days ago`;
}

// "Mon, Dec 14" for a plain calendar date (no zone shift).
export const dayText = (iso) => new Date(`${String(iso).slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

// "5m ago" / "3h ago" / "Dec 14" (the date in Pacific time). Accepts ISO or SQLite "YYYY-MM-DD HH:MM:SS" (UTC).
export function ago(utc, now = Date.now()) {
  const s = String(utc || "");
  if (!s) return "";
  const t = Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(" ", "T")}Z`);
  if (!Number.isFinite(t)) return "";
  const mins = Math.round((now - t) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  if (mins < 48 * 60) return `${Math.round(mins / 60)}h ago`;
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: PT });
}
