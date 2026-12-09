const express = require("express");
const adb = require("../lib/db");
const house = require("../lib/sources/houseDisclosures");
const senate = require("../lib/sources/senateDisclosures");
const { matchTracked } = require("../lib/congressTrades");

const router = express.Router();
router.param("symbol", require("../lib/symbol").symbolParam);
const DAYS = 60;

async function trackedSymbols() {
  const owned = (await adb.many("SELECT symbol FROM positions")).map((r) => r.symbol);
  const watched = (await adb.many("SELECT symbol FROM watchlist")).map((r) => r.symbol);
  return { owned, tracked: [...new Set([...owned, ...watched])] };
}

// Both chambers' filings, each tagged with its chamber. The Senate fetch degrades to empty
// (not fatal) if the site's agreement flow or search endpoint changes shape.
async function getBothChambers(days) {
  const [h, s] = await Promise.all([
    house.getRecentPtrs(days),
    senate.getRecentPtrs(days).catch((err) => ({ filings: [], paperCount: 0, error: err.message })),
  ]);
  return {
    filings: [
      ...h.filings.map((f) => ({ ...f, chamber: "House" })),
      ...s.filings.map((f) => ({ ...f, chamber: "Senate" })),
    ],
    paperCount: h.paperCount + (s.paperCount || 0),
    senateError: s.error || null,
  };
}

// House and Senate members' reported trades (last 60 days of filings) in holdings and watchlist
// names, plus the most-traded tickers overall for context.
router.get("/congress-trades", async (req, res) => {
  try {
    const { filings, paperCount, senateError } = await getBothChambers(DAYS);
    const { owned, tracked } = await trackedSymbols();
    const matched = matchTracked(filings, tracked).map((t) => ({ ...t, owned: owned.includes(t.ticker) }));
    const counts = new Map();
    for (const t of filings.flatMap((f) => f.trades)) counts.set(t.ticker, (counts.get(t.ticker) || 0) + 1);
    const mostTraded = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([ticker, n]) => ({ ticker, n }));
    res.json({
      days: DAYS, matched, mostTraded,
      filingCount: filings.length,
      tradeCount: filings.reduce((s, f) => s + f.trades.length, 0),
      unreadable: filings.filter((f) => f.error).length,
      paperCount,
      senateError,
    });
  } catch (err) {
    res.json({ days: DAYS, matched: [], mostTraded: [], error: err.message });
  }
});

router.get("/research/:symbol/congress-trades", async (req, res) => {
  const symbol = req.params.symbol.toUpperCase().trim();
  try {
    const { filings } = await getBothChambers(DAYS);
    res.json({ symbol, days: DAYS, trades: matchTracked(filings, [symbol]) });
  } catch (err) {
    res.json({ symbol, days: DAYS, trades: [], error: err.message });
  }
});

module.exports = router;
