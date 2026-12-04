const express = require("express");
const { requireSignedIn } = require("../middleware/auth");
const { screen } = require("../lib/data/screen");
const { configured, keyProblem } = require("../lib/data/finviz");
const { canExpose } = require("../lib/data/license");
const { marketOverview } = require("../lib/data/market");

const router = express.Router();
const FILTERS = ["marketCap", "sector", "peMax", "dividendYieldMin", "avgVolumeMin", "priceMin", "exchange"];

router.get("/data/status", requireSignedIn, (req, res) => {
  res.json({ finviz: { configured: configured(), problem: keyProblem() } });
});

router.get("/data/screen", requireSignedIn, async (req, res) => {
  const filters = {};
  for (const k of FILTERS) if (req.query[k] !== undefined && req.query[k] !== "") filters[k] = req.query[k];
  const out = await screen(filters, { limit: Math.min(Number(req.query.limit) || 100, 500), refresh: req.query.refresh === "1" });
  out.rows = out.rows.filter((r) => canExpose(r, "members"));
  res.json(out);
});

router.get("/data/market", requireSignedIn, async (req, res) => {
  const out = await marketOverview();
  // ?range=1w|1m|3m adds the biggest movers over that window (needs a few days of stored history).
  if (req.query.range) out.movers = await require("../lib/data/market").moversOver(String(req.query.range));
  res.json(out);
});

// What the daily market scan agent reads: holdings and watchlist moves, breadth, failing data checks.
router.get("/data/market-scan", requireSignedIn, async (req, res) => {
  res.json(await require("../lib/data/marketScan").scan());
});

// The daily fund briefing (code only, stored data): moves, new events on held names, what is waiting.
router.get("/fund/briefing", requireSignedIn, async (req, res) => {
  res.json(await require("../lib/fundBriefing").build());
});

// One symbol from the universe (what the screener last saw), for the ticker page.
router.get("/data/ticker/:symbol", requireSignedIn, async (req, res) => {
  const sym = String(req.params.symbol || "").toUpperCase();
  if (!/^[A-Z0-9.\-]{1,12}$/.test(sym)) return res.status(400).json({ error: "Bad symbol." });
  const out = await screen({}, { limit: 5000 });
  const row = out.rows.find((r) => r.symbol === sym && canExpose(r, "members")) || null;
  res.json({ row, source: out.source, as_of: out.as_of, configured: out.configured, stale: out.stale, history: row ? await require("../lib/data/universe").history(sym, 90) : [], latest: await require("../lib/data/tickerLatest").tickerLatest(sym) });
});

module.exports = router;
