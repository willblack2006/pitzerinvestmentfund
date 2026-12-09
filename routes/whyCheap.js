// "Why is it cheap?" investigations (lib/agents/workflows/whyCheap.js). Auto-mounted under /api.
//   GET  /api/research/:symbol/why-cheap   the latest finished investigation, or { output: null }
//   POST /api/research/:symbol/why-cheap   run one (AI members), reusing today's unless { force: true }
const express = require("express");
const { requireSignedIn, requireAi } = require("../middleware/auth");
const wc = require("../lib/agents/workflows/whyCheap");

const router = express.Router();
router.param("symbol", require("../lib/symbol").symbolParam);
const symbolOf = (req) => {
  const s = String(req.params.symbol || "").toUpperCase().trim();
  return /^[A-Z0-9.\-]{1,12}$/.test(s) ? s : null;
};

router.get("/research/:symbol/why-cheap", requireSignedIn, async (req, res) => {
  const s = symbolOf(req);
  if (!s) return res.status(400).json({ error: "Bad symbol." });
  res.json((await wc.latest(s)) || { output: null });
});

router.post("/research/:symbol/why-cheap", requireAi, async (req, res) => {
  const s = symbolOf(req);
  if (!s) return res.status(400).json({ error: "Bad symbol." });
  try {
    res.json(await wc.whyCheap(s, { memberId: req.member.id, force: req.body?.force === true }));
  } catch (err) {
    if (/OPENAI_API_KEY/.test(err.message)) return res.status(503).json({ error: "Investigations need the OpenAI key on the server." });
    res.status(err.status || 502).json({ error: err.expose || err.status ? err.message : `The investigation failed: ${String(err.message).slice(0, 200)}`, code: err.code, runId: err.runId });
  }
});

router.autoMount = true;
module.exports = router;
