// Events timeline (rebuild plan step 2.1). Auto-mounted under /api.
//   GET /api/alt-events/:symbol?kinds=earnings,deal&before=YYYY-MM-DD&beforeId=123&limit=50
// Members only (the whole /api tree needs a signed-in member). Rows not licensed for redistribution
// are kept for members; list() takes redistributableOnly for any future public route.
const express = require("express");
const altEvents = require("../lib/altEvents");

const router = express.Router();
router.param("symbol", require("../lib/symbol").symbolParam);

router.get("/alt-events/:symbol", async (req, res) => {
  const symbol = req.params.symbol; // validated and normalized by router.param
  const [events, counts] = await Promise.all([ // adb-ok
    altEvents.list({ ticker: symbol, kinds: req.query.kinds || [], before: req.query.before || null, beforeId: req.query.beforeId || null, limit: req.query.limit, redistributableOnly: !req.member }),
    altEvents.counts(symbol),
  ]);
  res.json({ symbol, kinds: altEvents.KINDS, counts, events });
});

module.exports = router;
module.exports.autoMount = true;
