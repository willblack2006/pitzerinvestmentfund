// Portfolio management (E2): target weights and rebalance (FD-1), cash/dividend/drift calendar (FD-5),
// what-if sandbox (FD-7), liquidity watch (FD-22). Every route needs sign-in (deny-by-default in
// middleware/auth.js); writing targets is admin-only. No route here records a trade.
const express = require("express");
const { requireAdmin, logActivity } = require("../middleware/auth");
const rebalance = require("../lib/rebalance");
const whatIf = require("../lib/whatIf");
const liquidity = require("../lib/liquidity");

const router = express.Router();
const fail = (res, e) => res.status(e.status || 500).json({ error: e.message });
const numQ = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : d; };

router.get("/portfolio/targets", async (req, res) => {
  try { res.json(await rebalance.getTargets()); } catch (e) { fail(res, e); }
});

// Body: { targets: { AAPL: 5, Cash: 10, MSFT: null } }. null removes a target.
router.put("/portfolio/targets", requireAdmin, async (req, res) => {
  try {
    const r = await rebalance.saveTargets(req.body?.targets, req.member.name);
    await logActivity(req, "targets.update", r);
    res.json(r);
  } catch (e) { fail(res, e); }
});

router.get("/portfolio/rebalance", async (req, res) => {
  try { res.json(await rebalance.overview({ minDriftPts: numQ(req.query.minDrift, 0.5, 0, 50) })); } catch (e) { fail(res, e); }
});

router.get("/portfolio/drift-calendar", async (req, res) => {
  try { res.json(await rebalance.calendar({ thresholdPts: numQ(req.query.threshold, 2, 0.1, 50), horizonDays: numQ(req.query.days, 90, 7, 365) })); } catch (e) { fail(res, e); }
});

router.get("/portfolio/liquidity", async (req, res) => {
  try { res.json(await liquidity.overview({ participation: req.query.participation })); } catch (e) { fail(res, e); }
});

// Read-only: applies the trades in memory and returns the result. Saves nothing.
router.post("/portfolio/whatif", async (req, res) => {
  try {
    const list = Array.isArray(req.body?.trades) ? req.body.trades : [];
    if (!list.length) return res.status(400).json({ error: "Add at least one hypothetical trade." });
    if (list.length > whatIf.MAX_TRADES) return res.status(400).json({ error: `At most ${whatIf.MAX_TRADES} trades at a time.` });
    res.json(await whatIf.run(list));
  } catch (e) { fail(res, e); }
});

module.exports = router;
