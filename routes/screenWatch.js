// E3: saved-screen alerts, weekly "what changed", field-change alerts, the sentence-to-alert builder, the
// revision heatmap and the point-in-time screen backtest. Auto-mounted under /api. Every route needs sign-in;
// alert rules and "alert me" flags are per member (each member only ever sees and edits their own).
const express = require("express");
const { requireSignedIn } = require("../middleware/auth");
const adb = require("../lib/db");
const watch = require("../lib/screenWatch");
const fieldAlerts = require("../lib/fieldAlerts");
const backtest = require("../lib/screenBacktest");

const router = express.Router();
const fail = (res, e) => (e.status ? res.status(e.status).json({ error: e.message }) : (console.error("[screen-watch]", e.message), res.status(500).json({ error: "Something went wrong. Try again." })));
const id = (v) => Number(v) | 0;

// Weekly "what changed": entries and exits per saved screen and the biggest moves in holdings.
router.get("/data/screen-watch/changes", requireSignedIn, async (req, res) => {
  try { res.json(await watch.weeklyChanges({ memberId: req.member.id, days: req.query.days })); } catch (e) { fail(res, e); }
});

// Turn "alert me" on or off for one saved screen (for the signed-in member only).
router.put("/data/screen-watch/:viewId", requireSignedIn, async (req, res) => {
  try { res.json(await watch.setWatch(id(req.params.viewId), req.member.id, !!req.body?.enabled)); } catch (e) { fail(res, e); }
});

router.get("/data/screen-watch/heatmap", requireSignedIn, async (req, res) => {
  try { res.json(await watch.revisionHeatmap({ scope: req.query.scope === "watchlist" ? "watchlist" : "holdings" })); } catch (e) { fail(res, e); }
});

router.get("/data/screen-watch/backtest", requireSignedIn, async (req, res) => {
  try {
    const v = await adb.one("SELECT name, filters FROM screen_views WHERE id = ?", [id(req.query.view)]);
    if (!v) return res.status(404).json({ error: "No such saved screen." });
    res.json({ name: v.name, ...(await backtest.run({ filtersJson: v.filters, horizon: req.query.horizon })) });
  } catch (e) { fail(res, e); }
});

// ---- Field-change alerts (the member's own) ----
router.get("/data/field-alerts", requireSignedIn, async (req, res) => {
  try { res.json({ rules: await fieldAlerts.listRules(req.member.id), fields: Object.entries(fieldAlerts.FIELDS).map(([key, f]) => ({ key, label: f.label })), ops: fieldAlerts.OPS, limit: fieldAlerts.MAX_PER_MEMBER, note: "Checked after each nightly market pull, against stored daily values (price, P/E, market cap, volume, daily change). It alerts when the condition becomes true." }); } catch (e) { fail(res, e); }
});
router.post("/data/field-alerts", requireSignedIn, async (req, res) => {
  try { res.status(201).json(await fieldAlerts.createRule(req.member.id, req.body || {})); } catch (e) { fail(res, e); }
});
router.patch("/data/field-alerts/:id", requireSignedIn, async (req, res) => {
  try { await fieldAlerts.setActive(req.member.id, id(req.params.id), !!req.body?.active); res.json({ ok: true }); } catch (e) { fail(res, e); }
});
router.delete("/data/field-alerts/:id", requireSignedIn, async (req, res) => {
  try { await fieldAlerts.deleteRule(req.member.id, id(req.params.id)); res.json({ ok: true }); } catch (e) { fail(res, e); }
});
// A sentence to a rule, read locally (no AI). Saves nothing: the page shows the result for confirmation and
// the member saves it with POST /data/field-alerts.
router.post("/data/field-alerts/parse", requireSignedIn, (req, res) => {
  res.json({ ...fieldAlerts.parseText(req.body?.text), usedAi: false });
});

router.autoMount = true;
module.exports = router;
