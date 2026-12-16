// Security master and the name-matching review queue (rebuild plan step 1.3). Auto-mounted.
//   GET  /api/securities/search?q=           ticker or company name -> [{ ticker, cik, name, score }]
//   GET  /api/securities/aliases?status=     review queue (pending | confirmed | rejected | auto) + counts
//   POST /api/securities/aliases/:id/confirm { ticker }
//   POST /api/securities/aliases/:id/reject
//   POST /api/securities/aliases/:id/reopen  back to the queue
// Admins only (the nav labels this page admin): every change records who made it. Search stays open to members.
const express = require("express");
const sm = require("../lib/securityMaster");
const { requireSignedIn, requireAdmin, logActivity } = require("../middleware/auth");

const router = express.Router();
const STATUSES = new Set(["pending", "confirmed", "rejected", "auto"]);

router.get("/securities/search", requireSignedIn, async (req, res) => {
  res.json({ results: await sm.search(String(req.query.q || "").slice(0, 100)) });
});

router.get("/securities/aliases", requireAdmin, async (req, res) => {
  const status = STATUSES.has(req.query.status) ? req.query.status : "pending";
  res.json({ status, aliases: await sm.queue({ status, limit: 200 }), counts: await sm.counts() });
});

const id = (req) => Number(req.params.id) || 0;
router.post("/securities/aliases/:id/confirm", requireAdmin, async (req, res) => {
  const a = await sm.confirm(id(req), req.body?.ticker, req.member.id);
  await logActivity(req, "alias.confirm", { id: a.id, alias: a.alias_raw, ticker: a.ticker });
  res.json({ alias: a });
});
router.post("/securities/aliases/:id/reject", requireAdmin, async (req, res) => {
  const a = await sm.reject(id(req), req.member.id);
  await logActivity(req, "alias.reject", { id: a.id, alias: a.alias_raw });
  res.json({ alias: a });
});
router.post("/securities/aliases/:id/reopen", requireAdmin, async (req, res) => {
  await sm.reopen(id(req));
  await logActivity(req, "alias.reopen", { id: id(req) });
  res.json({ ok: true });
});

module.exports = router;
module.exports.autoMount = true;
