// Shared return/risk math (PR-05, decision D3). ONE Sharpe ratio for the whole app: Performance,
// the rolling chart, the research Risk tab and paper trading all call sharpe() here.
//
//   Sharpe = mean(daily excess return) / stdev(daily excess return) × √252
//   daily excess = daily simple return − that day's risk-free rate / 252
//   sample (n − 1) variance; null when there are fewer than 2 returns or no variance.
//
// The risk-free rate is the 3-month T-bill (FRED DTB3, see lib/sources/fred.js getRiskFree), one
// rate per date, carried forward over gaps. Every Sharpe is returned as
// { value, rf, rfSource } so the page can say which rate it used: rf is the average annual rate
// over the window (a fraction, 0.043 = 4.3%), rfSource "fred" | "cache" | "fallback".
// Pure functions, no I/O.

const FALLBACK_RF = 0.04;

const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
function stdev(xs) {
  if (xs.length < 2) return null;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
}

// A risk-free input can be a number (annual fraction), null (fallback constant), or the object
// getRiskFree() returns: { observations: [{ date, rate }] oldest first, latest, source }.
function normalizeRf(rf) {
  if (rf && typeof rf === "object" && Array.isArray(rf.observations)) return rf;
  if (Number.isFinite(rf)) return { observations: [], latest: rf, source: "fixed" };
  return { observations: [], latest: FALLBACK_RF, source: "fallback" };
}

// Annual risk-free rate on a date: the last observation on or before it (carried forward over
// weekends, holidays and FRED gaps). Before the first observation, the first one. No date or no
// observations: the latest rate.
function rfOn(rf, date) {
  const r = normalizeRf(rf);
  const obs = r.observations;
  if (!date || !obs.length) return r.latest;
  if (date < obs[0].date) return obs[0].rate;
  // Binary search for the last obs.date <= date.
  let lo = 0, hi = obs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (obs[mid].date <= date) lo = mid; else hi = mid - 1;
  }
  return obs[lo].rate;
}

// Trading days (weekdays) from date a to date b, exclusive of a. Holidays count as trading days;
// close enough for annualizing, and exact for a plain daily series.
function weekdaysBetween(a, b) {
  const t0 = Date.parse(`${a}T00:00:00Z`), t1 = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) return 0;
  const days = Math.round((t1 - t0) / 864e5);
  let n = Math.floor(days / 7) * 5;
  for (let d = 1, dow = new Date(t0).getUTCDay(); d <= days % 7; d++) { const w = (dow + d) % 7; if (w !== 0 && w !== 6) n++; }
  return n;
}

// Spacing of a value series by its dates (`dates` has one more entry than the returns): trading
// days in each interval and the periods per year to annualize with (252 / median interval). A
// daily series gives 252; weekly snapshots about 50; monthly about 12. So Sharpe and volatility
// aren't inflated by ~√(gap) when snapshots skip days.
function spacing(dates) {
  const gaps = [];
  for (let i = 1; i < (dates || []).length; i++) gaps.push(Math.max(1, weekdaysBetween(dates[i - 1], dates[i])));
  if (!gaps.length) return { gaps, periodsPerYear: 252, tradingDays: 0 };
  const sorted = [...gaps].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { gaps, periodsPerYear: 252 / median, tradingDays: gaps.reduce((t, g) => t + g, 0) };
}

// returns: simple returns per period (daily by default). dates (optional): the date each return
// lands on, same length, used to pick that day's rate. rf: see normalizeRf. For non-daily series
// pass gaps (trading days in each interval, from spacing()) and periodsPerYear: each interval's
// risk-free is that day's rate / 252 × its trading days, and the ratio is annualized by
// √periodsPerYear.
function sharpe(returns, { dates = null, rf = null, gaps = null, periodsPerYear = 252 } = {}) {
  const r = normalizeRf(rf);
  const rets = (returns || []).map(Number);
  const rates = rets.map((_, i) => rfOn(r, dates ? dates[i] : null));
  const avgRf = rates.length ? mean(rates) : r.latest;
  const out = { value: null, rf: avgRf, rfSource: r.source };
  if (rets.length < 2 || !rets.every(Number.isFinite)) return out;
  const excess = rets.map((x, i) => x - (rates[i] / 252) * (gaps?.[i] || 1));
  const sd = stdev(excess);
  if (!(sd > 1e-12)) return out;
  out.value = (mean(excess) / sd) * Math.sqrt(periodsPerYear);
  return out;
}

// Years between the first and last date of a daily series, by the calendar (B-03): holiday gaps
// and partial years are measured right. Falls back to (N − 1) returns / 252 without parseable dates.
function yearsBetween(dates) {
  if (!dates || dates.length < 2) return 0;
  const a = Date.parse(`${dates[0]}T00:00:00Z`), b = Date.parse(`${dates.at(-1)}T00:00:00Z`);
  if (Number.isFinite(a) && Number.isFinite(b) && b > a) return (b - a) / (365.25 * 864e5);
  return (dates.length - 1) / 252;
}

// Compound annual growth from a total return over `years`. null for under ~2 weeks (meaningless).
function annualize(totalReturn, years) {
  if (!Number.isFinite(totalReturn) || !(years > 0.04)) return null;
  return Math.pow(1 + totalReturn, 1 / years) - 1;
}

module.exports = { FALLBACK_RF, sharpe, spacing, weekdaysBetween, rfOn, normalizeRf, yearsBetween, annualize, stdev, mean };
