// Model routes (Phase 4), admins only. Auto-mounted under /api.
//   GET  /api/admin/llm-routes                  every feature's route and its last eval result
//   POST /api/admin/llm-routes/:feature/demote  put a feature back on its tier default
const express = require("express");
const { requireAdmin } = require("../middleware/auth");
const { routes } = require("../lib/llm");

const router = express.Router();
router.get("/admin/llm-routes", requireAdmin, async (req, res) => {
  res.json({ passBar: routes.PASS_BAR, routes: await routes.list() });
});
router.post("/admin/llm-routes/:feature/demote", requireAdmin, async (req, res) => {
  await routes.demote(String(req.params.feature).slice(0, 80), `demoted by ${req.member?.name || "an admin"}`);
  res.json({ ok: true });
});
router.autoMount = true;
module.exports = router;
