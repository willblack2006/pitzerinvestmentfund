// Events timeline (rebuild plan step 2.1). Auto-mounted under /api.
//   GET /api/alt-events/:symbol?kinds=earnings,deal&before=YYYY-MM-DD&beforeId=123&limit=50
// Public data only, so visitors can read it like the rest of the research page.
const express = require("express");
const altEvents = require("../lib/altEvents");

const router = express.Router();

router.get("/alt-events/:symbol", async (req, res) => {
  const symbol = String(req.params.symbol || "").toUpperCase();
  if (!/^[A-Z0-9.\-^]{1,12}$/.test(symbol)) return res.status(400).json({ error: "Bad ticker." });
  const [events, counts] = await Promise.all([ // adb-ok
    altEvents.list({ ticker: symbol, kinds: req.query.kinds || [], before: req.query.before || null, beforeId: req.query.beforeId || null, limit: req.query.limit }),
    altEvents.counts(symbol),
  ]);
  res.json({ symbol, kinds: altEvents.KINDS, counts, events });
});

module.exports = router;
module.exports.autoMount = true;
