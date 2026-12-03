const express = require("express");
const { requireSignedIn } = require("../middleware/auth");
const { screen } = require("../lib/data/screen");
const { configured } = require("../lib/data/finviz");
const { canExpose } = require("../lib/data/license");

const router = express.Router();
const FILTERS = ["marketCap", "sector", "peMax", "dividendYieldMin", "avgVolumeMin", "priceMin", "exchange"];

router.get("/data/status", requireSignedIn, (req, res) => {
  res.json({ finviz: { configured: configured() } });
});

router.get("/data/screen", requireSignedIn, async (req, res) => {
  const filters = {};
  for (const k of FILTERS) if (req.query[k] !== undefined && req.query[k] !== "") filters[k] = req.query[k];
  const out = await screen(filters, { limit: Math.min(Number(req.query.limit) || 100, 500), refresh: req.query.refresh === "1" });
  out.rows = out.rows.filter((r) => canExpose(r, "members"));
  res.json(out);
});

module.exports = router;
