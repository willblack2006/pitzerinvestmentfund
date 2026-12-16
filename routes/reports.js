// E1 Reporting: fund report, position one-pager, semester/annual pack. Read-only, members only.
const express = require("express");
const { requireSignedIn } = require("../middleware/auth");
const reports = require("../lib/reports");
const { deadline } = require("../lib/deadline");

const router = express.Router();
router.param("symbol", require("../lib/symbol").symbolParam);

router.get("/reports/fund", requireSignedIn, async (req, res) => res.json(await reports.fundReport(req.query)));
router.get("/reports/fund.csv", requireSignedIn, async (req, res) => {
  const r = await reports.fundReport(req.query);
  res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="pif-report-${r.period.from}-to-${r.period.to}.csv"` });
  res.send(reports.fundCsv(r));
});
router.get("/reports/position/:symbol", requireSignedIn, async (req, res) => res.json(await reports.onePager(req.params.symbol)));
router.get("/reports/pack", requireSignedIn, deadline({ ms: 25000 }), async (req, res) => res.json(await reports.pack(req.query)));

router.autoMount = true;
module.exports = router;
