// Data health (rebuild plan step 1.1), admins only. Auto-mounted under /api (see server.js).
//   GET  /api/admin/data-health              every collector's last run, health and the warehouse size
//   POST /api/admin/data-health/:name/run    run one collector now (returns the finished run)
const express = require("express");
const { requireAdmin, logActivity } = require("../middleware/auth");
const collectors = require("../lib/collectors");
const adb = require("../lib/db");

collectors.loadAll(); // defines them even when the scheduler is off (tests, DISABLE_SCHEDULER)

const router = express.Router();

router.get("/admin/data-health", requireAdmin, async (req, res) => {
  const out = await collectors.status();
  // Which database the app is on, and (Postgres) how many migrations are applied and how big the database is.
  const database = { driver: adb.driver };
  if (adb.driver === "postgres") {
    const size = require("../lib/data/dbSize");
    database.migrations = Number((await adb.one("SELECT COUNT(*) AS n FROM public.schema_migrations")).n);
    Object.assign(database, await size.dbSize(), { tables: await size.biggestTables() });
  }
  res.json({ ...out, database, checks: await require("../lib/data/validate").latest() });
});

// Pull the Finviz universe now (instead of waiting for the after-close job); reports the real error if the pull fails.
router.post("/admin/universe/pull", requireAdmin, async (req, res) => {
  try { res.json({ ok: true, ...(await require("../lib/data/universe").pullUniverse()) }); }
  catch (err) { res.status(502).json({ ok: false, error: String(err.message || err).slice(0, 300) }); }
});

// Calls the Finviz quote, news and insider exports once each and shows their headers, so the formats can be confirmed.
router.post("/admin/finviz/probe", requireAdmin, async (req, res) => {
  try { res.json({ ok: true, exports: await require("../lib/data/finviz").probe() }); }
  catch (err) { res.status(502).json({ ok: false, error: String(err.message || err).slice(0, 300) }); }
});

router.post("/admin/data-checks/run", requireAdmin, async (req, res) => {
  res.json(await require("../lib/data/validate").validate());
});

const runningByHand = new Set();
router.post("/admin/data-health/:name/run", requireAdmin, async (req, res, next) => {
  const { name } = req.params;
  if (!collectors.list().some((c) => c.name === name)) return res.status(404).json({ error: "No such collector." });
  const scheduled = require("../lib/platform/jobs").status().find((j) => j.name === `collector:${name}`);
  if (runningByHand.has(name) || scheduled?.running) return res.status(409).json({ error: "That collector is already running." });
  runningByHand.add(name);
  try {
    const run = await collectors.run(name, "manual");
    await logActivity(req, "collector.run", { name, status: run.status });
    res.json({ run });
  } catch (err) { next(err); } finally { runningByHand.delete(name); }
});

module.exports = router;
module.exports.autoMount = true;
