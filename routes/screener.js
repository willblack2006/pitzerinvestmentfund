const express = require("express");
const adb = require("../lib/db");
const yahoo = require("../lib/sources/yahoo");
const finnhub = require("../lib/sources/finnhub");

const router = express.Router();

// The peer scan fans out to Yahoo and Finnhub for every holding (about 30 s), so the last result
// is kept for 6 hours per set of holdings (R-12). `?refresh=1` rebuilds it.
const TTL_MS = 6 * 60 * 60 * 1000;
let cache = null; // { key, at, ranked, holdingsCount, pending }
const clearCache = () => { cache = null; };

router.get("/screener", async (req, res) => {
  const holdings = (await adb.many("SELECT symbol FROM positions ORDER BY symbol ASC")).map((r) => r.symbol);
  const watchlisted = (await adb.many("SELECT symbol FROM watchlist")).map((r) => r.symbol);
  const owned = new Set(holdings);
  const watched = new Set(watchlisted);
  const key = holdings.join(",");
  const reply = (c) => res.json({ holdingsCount: c.holdingsCount, asOf: new Date(c.at).toISOString(), cached: c.cached, candidates: c.ranked.map((r) => ({ ...r, watched: watched.has(r.symbol) })) });
  if (cache && cache.key === key && !req.query.refresh && Date.now() - cache.at < TTL_MS) return reply({ ...cache, cached: true });

  const peerResults = await Promise.allSettled(holdings.map((s) => yahoo.getPeers(s)));

  const candidateSources = {}; // candidate symbol -> set of holdings that suggested it
  peerResults.forEach((r, i) => {
    if (r.status !== "fulfilled") return;
    for (const peer of r.value) {
      if (owned.has(peer)) continue;
      if (!candidateSources[peer]) candidateSources[peer] = new Set();
      candidateSources[peer].add(holdings[i]);
    }
  });

  // Rank by how many holdings suggested each candidate BEFORE capping, so the cap drops
  // the weakest candidates rather than arbitrary ones.
  const candidates = Object.keys(candidateSources)
    .sort((a, b) => candidateSources[b].size - candidateSources[a].size)
    .slice(0, 40);
  const metricResults = await Promise.allSettled(candidates.map((s) => finnhub.getMetrics(s)));

  const ranked = candidates.map((symbol, i) => {
    const metrics = metricResults[i].status === "fulfilled" ? metricResults[i].value : null;
    return {
      symbol,
      sourcedFrom: [...candidateSources[symbol]],
      peTTM: metrics?.peTTM ?? null,
      marketCap: metrics?.marketCap ?? null,
      revenueGrowthTTM: metrics?.revenueGrowthTTM ?? null,
      priceChange1Y: metrics?.priceChange1Y ?? null,
    };
  });

  ranked.sort((a, b) => b.sourcedFrom.length - a.sourcedFrom.length);

  cache = { key, at: Date.now(), ranked, holdingsCount: holdings.length };
  reply({ ...cache, cached: false });
});

module.exports = router;
module.exports.clearCache = clearCache;
