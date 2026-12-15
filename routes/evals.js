// Live checks (lib/evalLive.js, docs/eval-loop.md): admins start a run and read its findings. Auto-mounted.
const express = require("express");
const { requireAdmin, logActivity } = require("../middleware/auth");
const evalLive = require("../lib/evalLive");

const router = express.Router();

router.get("/admin/evals", requireAdmin, (req, res) => {
  res.json({ running: evalLive.isRunning(), checks: evalLive.CHECK_KEYS.map((key) => ({ key, label: evalLive.LABELS[key] })), aiConfigured: Boolean(process.env.OPENAI_API_KEY), maxUsd: Number(process.env.EVALS_MAX_USD || process.env.AGENT_EVALS_MAX_USD) || 1, weekly: process.env.EVALS_WEEKLY === "1", reports: evalLive.list() });
});

router.get("/admin/evals/:id.md", requireAdmin, (req, res) => {
  const r = evalLive.get(req.params.id);
  if (!r) return res.status(404).json({ error: "No such report." });
  res.type("text/markdown; charset=utf-8").send(evalLive.markdown(r));
});

router.get("/admin/evals/:id", requireAdmin, (req, res) => {
  const r = evalLive.get(req.params.id);
  if (!r) return res.status(404).json({ error: "No such report." });
  res.json(r);
});

// Starts a run in the background (they take minutes) and answers right away; the page polls GET /admin/evals.
router.post("/admin/evals/run", requireAdmin, async (req, res) => {
  if (evalLive.isRunning()) return res.status(409).json({ error: "A live check run is already in progress." });
  const only = Array.isArray(req.body?.only) ? req.body.only.filter((k) => evalLive.CHECK_KEYS.includes(k)) : null;
  const cap = Number(req.body?.maxUsd);
  const maxUsd = Number.isFinite(cap) && cap >= 0 && cap <= 5 ? cap : undefined;
  evalLive.run({ only, maxUsd, trigger: "manual" }).catch((e) => console.error("[evals] run failed:", e.message));
  try { await logActivity(req, "evals.run", { only, maxUsd }); } catch { /* activity log is best effort */ }
  res.status(202).json({ started: true });
});

module.exports = router;
module.exports.autoMount = true;
