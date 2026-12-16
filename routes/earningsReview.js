// E5: earnings-week pack (FD-21), earnings reaction history (FD-17), sizing helper (FD-4), holding review queue (FD-8)
// and the monthly bear-case batch (FD-33). Every route needs sign-in (deny-by-default in middleware/auth.js); the
// bear-case dry run is admin-only. Nothing here changes a position, a pitch or a trade.
const express = require("express");
const { requireSignedIn, requireAdmin, logActivity } = require("../middleware/auth");
const pack = require("../lib/earningsPack");
const history = require("../lib/earningsHistory");
const sizing = require("../lib/sizing");
const queue = require("../lib/reviewQueue");
const bear = require("../lib/bearCaseBatch");

const router = express.Router();
const wrap = (fn) => async (req, res) => { try { res.json(await fn(req)); } catch (e) { if (!e.status) console.error("[e5]", e); res.status(e.status || 500).json({ error: e.status ? e.message : "Something went wrong. Try again." }); } };
const SYM = /^[A-Za-z0-9.\-]{1,10}$/;
const badReq = (m) => Object.assign(new Error(m), { status: 400 });

router.get("/earnings/week", requireSignedIn, wrap((req) => pack.build({ days: Math.min(14, Math.max(1, parseInt(req.query.days, 10) || 7)) })));

router.get("/research/:symbol/earnings-history", requireSignedIn, wrap((req) => {
  if (!SYM.test(req.params.symbol)) throw badReq("Enter a ticker symbol.");
  return history.forSymbol(req.params.symbol);
}));

router.get("/sizing/:symbol", requireSignedIn, wrap((req) => {
  if (!SYM.test(req.params.symbol)) throw badReq("Enter a ticker symbol.");
  const direction = ["buy", "add", "trim", "sell"].includes(req.query.direction) ? req.query.direction : "buy";
  return sizing.forSymbol(req.params.symbol, { conviction: req.query.conviction, direction });
}));

router.get("/portfolio/review-queue", requireSignedIn, wrap(async () => ({ ...(await queue.build()), pitchReviews: await require("../lib/pitchLifecycle").reviewDue().catch(() => []) })));

router.get("/bear-cases", requireSignedIn, wrap(async () => ({ month: bear.month(), items: await bear.latest() })));

// Admin dry run: who would be asked and what the budget looks like. Calls no model and saves nothing.
router.post("/bear-cases/dry-run", requireAdmin, async (req, res) => {
  try {
    const r = await bear.run({ dryRun: true });
    await logActivity(req, "bearcase.dryrun", { planned: r.planned.length, status: r.status });
    res.json(r);
  } catch (e) { console.error("[e5]", e); res.status(500).json({ error: "Something went wrong. Try again." }); }
});

module.exports = router;
