// E3 (FD-10): point-in-time backtest of a saved screen on the stored daily history.
// Only the fields screen_history keeps per day (price, P/E, market cap, volume, daily change) can be re-applied to a
// past day; any other filter in the saved screen is listed as ignored and the test runs on the looser remaining
// screen. Each formation day is a stored full-universe snapshot; the screen picks equal-weight names and the
// forward return runs to the snapshot `horizon` stored days later (non-overlapping periods), against (a) every stock
// that had a price on both days and (b) a benchmark total-return series when available.
// Honest limits, returned with every result: history is short (the pull began recently), names that left the pull
// between the two days have no exit price and are excluded (survivorship flatters results), prices are raw (no
// dividends) while the benchmark is dividend-adjusted, and equal weighting ignores costs and liquidity.
const adb = require("./db");
const screen = require("./data/screen");
const { canExpose } = require("./data/license");
const risk = require("./metrics/risk");
const { viewFilters } = require("./screenWatch");

const HIST_KEYS = new Set(["price", "pe", "marketCap", "volume", "changePct"]);
const MIN_UNIVERSE = 500;   // a day counts as a full snapshot only with this many stocks (backfilled days hold a few names)
const HORIZONS = [5, 21, 63];

const caveats = () => [
  "History is short: the nightly pull stores one snapshot a day and began recently, so there are few non-overlapping periods. Treat the numbers as an illustration, not evidence.",
  "Survivorship: stocks that dropped out of the pull between the two dates have no exit price and are left out, which flatters every result (the count is shown per period).",
  "Only price, P/E, market cap, volume and daily change are stored per day, so only filters on those are re-applied to the past. Other filters are ignored (listed below).",
  "Returns are price-only (no dividends), equal-weighted, with no costs. The benchmark is dividend-adjusted total return, so it is slightly favored.",
];

const toRow = (r) => ({ symbol: r.symbol, price: r.price, pe: r.pe, marketCap: r.market_cap, volume: r.volume, changePct: r.change_pct });
const ret = (a, b) => (a > 0 && b > 0 ? b / a - 1 : null);
const mean = (xs) => (xs.length ? risk.mean(xs) : null);

// Value of a dated series on or before `date` (bars: [{ date, close }] oldest first).
function benchAt(bars, date) {
  let hit = null;
  for (const b of bars) { if (b.date <= date) hit = b; else break; }
  return hit && hit.close > 0 ? hit.close : null;
}

// { filters } or { view } (a saved view row's filters JSON). bench: async () => bars | null (injectable for tests).
async function run({ filtersJson, horizon = 21, bench = defaultBench } = {}) {
  horizon = HORIZONS.includes(Number(horizon)) ? Number(horizon) : 21;
  const { filters, errors, sort } = viewFilters(filtersJson);
  if (!filters.length) return { state: "no_filters", message: errors[0] || "This screen has no filters to test.", caveats: caveats() };
  const testable = filters.filter((f) => HIST_KEYS.has(f.field));
  const ignored = filters.filter((f) => !HIST_KEYS.has(f.field)).map((f) => screen.toParam(f));
  if (!testable.length) return { state: "not_testable", message: "None of this screen's filters can be tested on past days: only price, P/E, market cap, volume and daily change are stored per day.", ignored, caveats: caveats() };

  const days = (await adb.many("SELECT day, COUNT(*) AS n FROM screen_history GROUP BY day HAVING COUNT(*) >= ? ORDER BY day", [MIN_UNIVERSE])).map((r) => r.day);
  const base = { testable: testable.map(screen.toParam), ignored, horizon, snapshots: days.length, firstDay: days[0] || null, lastDay: days[days.length - 1] || null, caveats: caveats() };
  if (days.length < horizon + 1) return { ...base, state: "insufficient_history", message: `Only ${days.length} full daily snapshot${days.length === 1 ? "" : "s"} stored${days[0] ? ` (since ${days[0]})` : ""}; a ${horizon}-day test needs at least ${horizon + 1}.`, periods: [] };

  const licensed = new Set((await screen.universeRows()).filter((r) => canExpose(r, "members")).map((r) => r.symbol));
  const load = async (d) => new Map((await adb.many("SELECT symbol, price, pe, market_cap, volume, change_pct FROM screen_history WHERE day = ?", [d])).filter((r) => licensed.has(r.symbol)).map((r) => [r.symbol, toRow(r)]));
  let bars = null, benchNote = null;
  try { bars = await bench(); } catch (e) { benchNote = `Benchmark unavailable: ${e.message}`; }
  if (!bars?.length && !benchNote) benchNote = "Benchmark unavailable.";

  const periods = [];
  for (let i = 0; i + horizon < days.length; i += horizon) {
    const [d0, d1] = [days[i], days[i + horizon]];
    const [A, B] = [await load(d0), await load(d1)];
    const universe = [], picked = [];
    let matched = 0, missingExit = 0;
    for (const [sym, a] of A) {
      const r = B.has(sym) ? ret(a.price, B.get(sym).price) : null;
      if (r !== null) universe.push(r);
      if (!(a.price > 0) || !testable.every((f) => screen.passes(a, f))) continue;
      matched++;
      if (r === null) missingExit++; else picked.push(r);
    }
    let benchRet = null;
    if (bars?.length) { const [x, y] = [benchAt(bars, d0), benchAt(bars, d1)]; benchRet = x && y ? ret(x, y) : null; }
    const avg = mean(picked), uni = mean(universe);
    periods.push({ from: d0, to: d1, matched, used: picked.length, missingExit, avgReturn: avg, universeReturn: uni, benchReturn: benchRet, excessVsUniverse: avg !== null && uni !== null ? avg - uni : null, excessVsBench: avg !== null && benchRet !== null ? avg - benchRet : null });
  }
  const scored = periods.filter((p) => p.avgReturn !== null);
  const col = (k) => mean(scored.map((p) => p[k]).filter((v) => v !== null));
  const summary = {
    periods: periods.length, scoredPeriods: scored.length,
    avgReturn: col("avgReturn"), avgUniverse: col("universeReturn"), avgBench: col("benchReturn"),
    avgExcessVsUniverse: col("excessVsUniverse"), avgExcessVsBench: col("excessVsBench"),
    beatUniverse: scored.filter((p) => p.excessVsUniverse > 0).length, beatBench: scored.filter((p) => p.excessVsBench > 0).length,
    missingExit: periods.reduce((s, p) => s + p.missingExit, 0),
  };
  return { ...base, state: scored.length ? "ok" : "no_matches", message: scored.length ? null : "The screen matched no stocks with a price on both days in any period.", benchNote, benchmark: "SPY (total return)", periods, summary, sort: sort || null };
}

async function defaultBench() { return require("./benchmarks").series("SPY", "2y"); }

module.exports = { run, benchAt, HORIZONS, HIST_KEYS, MIN_UNIVERSE };
