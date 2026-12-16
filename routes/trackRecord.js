const express = require("express");
const adb = require("../lib/db");
const { histories } = require("../lib/prices");
const benchmarks = require("../lib/benchmarks");
const { getSettings } = require("../lib/settings");
const yahoo = require("../lib/sources/yahoo");
const { isoPlusMonths } = require("../lib/periods");
const { marketDate } = require("../lib/metrics");
const { SCORING, didHitTarget, brierScore, hitRate, calibrationBuckets, groupStats, wilson, murphy, payoff, committeeScorecard, learningCurve } = require("../lib/calibration");

const router = express.Router();

// The New York market date a pitch was made. Stored timestamps are UTC ("YYYY-MM-DD HH:MM:SS");
// a bare date is taken as is.
function pitchDay(createdAt) {
  const t = String(createdAt || "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : `${t.replace(" ", "T")}Z`;
  return marketDate(iso) || t.slice(0, 10);
}

// Decided calls with a confidence level, a base-case target, and a horizon — everything the
// journal needs to grade. Pending ones (horizon not reached) are reported separately.
// ?scoring=touch (default: the target was touched at any daily close between the pitch date and
// the horizon) or ?scoring=horizon (the close at the horizon is at or beyond the target). B-09.
router.get("/track-record", async (req, res) => {
  const scoring = SCORING.includes(req.query.scoring) ? req.query.scoring : "touch";
  const pitches = await adb.many(`
    SELECT * FROM pitches WHERE confidencePct IS NOT NULL AND horizonMonths IS NOT NULL AND basePrice IS NOT NULL
      AND status IN ('approved', 'rejected', 'executed')
    ORDER BY createdAt
  `);
  if (!pitches.length) return res.json({ scoring, scorings: SCORING, rows: [], pending: [], brier: null, hitRate: null, buckets: [], byAnalyst: {}, bySector: {}, byDirection: {}, murphy: null, payoff: null, committee: null, learning: null, hitRateCi: null });

  const symbols = [...new Set(pitches.map((p) => p.symbol))];
  const [priceHistories, benchSeries] = await Promise.all([
    histories(symbols, "5y"),
    getSettings().then((s) => benchmarks.series(s.benchmark, "5y")).catch(() => []),
  ]);
  const benchByDate = new Map(benchSeries.map((p) => [p.date, p.close]));
  // Sector lookup is best-effort and cached long-term; a miss just drops that pitch from the
  // by-sector breakdown rather than failing the whole page.
  const sectors = {};
  await Promise.all(symbols.map(async (s) => {
    try { sectors[s] = (await yahoo.getSector(s)).sector || "Unknown"; } catch { sectors[s] = "Unknown"; }
  }));

  const rows = [], pending = [];
  for (const p of pitches) {
    const series = priceHistories[p.symbol] || [];
    // Calendar months from the pitch date (B-08), e.g. 2024-06-03 + 12 months = 2025-06-03.
    const pitchDate = pitchDay(p.createdAt);
    const horizonDate = isoPlusMonths(pitchDate, p.horizonMonths);
    const outcome = didHitTarget({ direction: p.direction, basePrice: p.basePrice, series, horizonDate, pitchDate, scoring });
    // Returns are total returns (adjusted closes) to compare with the total-return benchmark;
    // the target test above uses plain closes because a target is a price.
    const tr = yahoo.totalReturn(series);
    const atHorizon = tr.filter((pt) => pt.date >= pitchDate && pt.date <= horizonDate).at(-1);
    const atPitch = tr.find((pt) => pt.date >= pitchDate) || null; // no bar-0 fallback: a pitch newer than the data has no return yet
    const ret = atHorizon && atPitch && atHorizon.date >= atPitch.date ? atHorizon.close / atPitch.close - 1 : null;
    const benchStart = [...benchByDate.keys()].find((d) => d >= pitchDate);
    const benchEnd = [...benchByDate.keys()].filter((d) => d <= horizonDate).at(-1);
    const benchReturn = benchStart && benchEnd && benchEnd >= benchStart
      ? benchByDate.get(benchEnd) / benchByDate.get(benchStart) - 1 : null;
    const row = {
      id: p.id, status: p.status, symbol: p.symbol, direction: p.direction, author: p.author, sector: sectors[p.symbol] || "Unknown",
      confidencePct: p.confidencePct, horizonMonths: p.horizonMonths, horizonDate, basePrice: p.basePrice,
      outcome, return: ret, benchReturn, excessReturn: ret !== null && benchReturn !== null ? ret - benchReturn : null,
    };
    if (outcome === null) pending.push(row);
    else rows.push(row);
  }

  const items = rows.map((r) => ({ p: r.confidencePct / 100, outcome: r.outcome ? 1 : 0, analyst: r.author, sector: r.sector, direction: r.direction }));
  const reviews = Object.fromEntries((await adb.many("SELECT id, pitch_id FROM decision_journal WHERE kind = 'review' AND pitch_id IS NOT NULL").catch(() => [])).map((x) => [x.pitch_id, x.id]));
  res.json({
    reviews,
    scoring, scorings: SCORING,
    scoringNote: scoring === "horizon"
      ? "A call is a hit when the close at its horizon is at or beyond the target (below it for sells)."
      : "A call is a hit when any daily close between the pitch date and the horizon touched the target (intraday highs and lows are not used), even if the price fell back later.",
    rows, pending,
    brier: brierScore(items),
    hitRate: hitRate(items),
    hitRateCi: wilson(items.filter((x) => x.outcome).length, items.length),
    murphy: murphy(items),
    payoff: payoff(rows),
    committee: committeeScorecard(rows),
    learning: learningCurve(items),
    buckets: calibrationBuckets(items),
    byAnalyst: groupStats(items, (x) => x.analyst || "Unknown"),
    bySector: groupStats(items, (x) => x.sector || "Unknown"),
    byDirection: groupStats(items, (x) => x.direction || "Unknown"),
  });
});

module.exports = router;
module.exports.pitchDay = pitchDay;
