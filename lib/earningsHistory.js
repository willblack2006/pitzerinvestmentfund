// Earnings reaction history (E5, FD-17): how a stock moved after its past earnings dates, 1 day and 5 days,
// against SPY over the same days. Dates come from Finnhub (needs FINNHUB_API_KEY); closes from the stored/cached
// Yahoo daily chart. A date with no price bars around it is left out, never estimated.
const M = require("./metrics");

const NO_KEY = "Past earnings dates need a Finnhub key (FINNHUB_API_KEY), which isn't set, so reaction history can't be shown.";
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const pct = (a, b) => (isNum(a) && isNum(b) && b > 0 ? a / b - 1 : null);

// bars: [{ date, close }] oldest first. Reaction day = first session that can react to the report:
//   before the open (bmo): the report date itself, base = prior close.
//   after the close (amc) or unknown: the next session, base = the report-date close.
// Unknown timing is assumed after the close and flagged (timing: "assumed").
function reaction(bars, spy, date, hour) {
  const bmo = hour === "bmo";
  const idxOn = (arr, d) => { let i = -1; for (let k = 0; k < arr.length; k++) { if (arr[k].date <= d) i = k; else break; } return i; };
  const baseOf = (arr) => {
    if (bmo) { let i = -1; for (let k = 0; k < arr.length; k++) { if (arr[k].date < date) i = k; else break; } return i; }
    const i = idxOn(arr, date);
    return i >= 0 && arr[i].date === date ? i : -1; // an after-close report needs a bar for the report date itself
  };
  const move = (arr, base, n) => (base >= 0 && arr[base + n] ? pct(arr[base + n].close, arr[base].close) : null);
  const b = baseOf(bars), sb = baseOf(spy);
  const d1 = move(bars, b, 1), d5 = move(bars, b, 5), s1 = move(spy, sb, 1), s5 = move(spy, sb, 5);
  return {
    date, hour: hour || "", timing: hour === "bmo" || hour === "amc" ? "reported" : "assumed",
    move1d: d1, move5d: d5, spy1d: s1, spy5d: s5,
    vs1d: isNum(d1) && isNum(s1) ? d1 - s1 : null, vs5d: isNum(d5) && isNum(s5) ? d5 - s5 : null,
  };
}

function summarize(rows) {
  const got = rows.filter((r) => isNum(r.move1d));
  if (!got.length) return { n: 0 };
  const avg = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
  return {
    n: got.length,
    avgMove1d: avg(got.map((r) => r.move1d)),
    avgAbsMove1d: avg(got.map((r) => Math.abs(r.move1d))),
    avgVs1d: avg(got.filter((r) => isNum(r.vs1d)).map((r) => r.vs1d)),
    avgVs5d: avg(got.filter((r) => isNum(r.vs5d)).map((r) => r.vs5d)),
    up: got.filter((r) => r.move1d > 0).length, down: got.filter((r) => r.move1d < 0).length,
  };
}

// deps: { finnhub, yahoo } (tests pass fakes). Returns { symbol, available, reason, rows, summary, results }.
async function forSymbol(symbol, { limit = 8, deps = {} } = {}) {
  const sym = M.normSymbol(String(symbol));
  const finnhub = deps.finnhub || require("./sources/finnhub");
  const yahoo = deps.yahoo || require("./sources/yahoo");
  const base = { symbol: sym, source: "Finnhub earnings calendar, Yahoo daily closes", rows: [], summary: { n: 0 }, results: [] };
  if (!finnhub.apiKey()) return { ...base, available: false, reason: NO_KEY };
  let hist;
  try { hist = await finnhub.getEarningsHistory(sym, 3); } catch (e) { return { ...base, available: false, reason: `Past earnings dates could not be loaded: ${e.message}` }; }
  if (!hist.length) return { ...base, available: true, reason: "No past earnings dates were returned for this symbol." };
  let bars, spy;
  try { [bars, spy] = await Promise.all([yahoo.getChart(sym, "5y", "1d"), yahoo.getChart("SPY", "5y", "1d")]); }
  catch (e) { return { ...base, available: false, reason: `Price history could not be loaded: ${e.message}` }; }
  bars = bars.filter((b) => isNum(b.close)); spy = spy.filter((b) => isNum(b.close));
  const rows = hist.slice(0, limit).map((h) => ({ ...reaction(bars, spy, h.date, h.hour), epsActual: h.epsActual, epsEstimate: h.epsEstimate,
    surprisePct: isNum(h.epsActual) && isNum(h.epsEstimate) && h.epsEstimate !== 0 ? (h.epsActual - h.epsEstimate) / Math.abs(h.epsEstimate) : null,
    revenueActual: h.revenueActual, revenueEstimate: h.revenueEstimate }));
  return { ...base, available: true, reason: rows.some((r) => r.timing === "assumed") ? "Where Finnhub gives no before/after-market flag, the report is assumed to be after the close." : "", rows, summary: summarize(rows.filter((r) => isNum(r.move1d))), results: rows };
}

module.exports = { forSymbol, reaction, summarize, NO_KEY };
