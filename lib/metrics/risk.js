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

// returns: daily simple returns. dates (optional): the date each return lands on, same length,
// used to pick that day's rate. rf: see normalizeRf.
function sharpe(returns, { dates = null, rf = null } = {}) {
  const r = normalizeRf(rf);
  const rets = (returns || []).map(Number);
  const rates = rets.map((_, i) => rfOn(r, dates ? dates[i] : null));
  const avgRf = rates.length ? mean(rates) : r.latest;
  const out = { value: null, rf: avgRf, rfSource: r.source };
  if (rets.length < 2 || !rets.every(Number.isFinite)) return out;
  const excess = rets.map((x, i) => x - rates[i] / 252);
  const sd = stdev(excess);
  if (!(sd > 1e-12)) return out;
  out.value = (mean(excess) / sd) * Math.sqrt(252);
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

module.exports = { FALLBACK_RF, sharpe, rfOn, normalizeRf, yearsBetween, annualize, stdev, mean };
