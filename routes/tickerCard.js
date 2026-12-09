// Light data for the ticker hover/long-press card (PR-14 X1): name, price, day change, the fund's
// position, and which lists hold the symbol. Uses cached quotes; nothing here hits a heavy source.
const express = require("express");
const adb = require("../lib/db");
const yahoo = require("../lib/sources/yahoo");
const { requireSignedIn } = require("../middleware/auth");
const { getPrefs } = require("../lib/prefs");
const { currentValuation } = require("../lib/portfolio");

// A slow data source must not hold a hover card open: give up after 3 s and show what we have.
const within = (p, ms, fallback) => Promise.race([p.catch(() => fallback), new Promise((r) => setTimeout(() => r(fallback), ms).unref?.())]);

const router = express.Router();
router.param("symbol", require("../lib/symbol").symbolParam);

router.get("/ticker-card/:symbol", requireSignedIn, async (req, res) => {
  const symbol = req.params.symbol;
  const fundRow = await adb.one("SELECT 1 AS x FROM watchlist WHERE symbol = ?", [symbol]);
  const lists = await adb.many("SELECT w.name AS name FROM watchlists w JOIN watchlist_items i ON i.listId = w.id WHERE i.symbol = ? AND (w.ownerId = ? OR w.visibility = 'club') ORDER BY lower(w.name)", [symbol, req.member.id]);
  const [quotes, val, following] = await Promise.all([
    within(yahoo.getQuotes([symbol]), 3000, {}),
    within(currentValuation(), 3000, null),
    getPrefs(req.member.id).then((p) => p.myTickers || []).catch(() => []),
  ]);
  const q = quotes[symbol] || null;
  let position = null;
  if (val) {
    const i = val.rows.findIndex((r) => r.symbol === symbol);
    if (i >= 0) {
      const m = val.v.rows[i];
      position = { shares: val.rows[i].shares, weight: m.weight ?? null, value: m.value ?? null, gainPct: m.gainPct ?? null };
    }
  }
  res.json({
    symbol,
    name: q?.name || val?.rows.find((r) => r.symbol === symbol)?.name || null,
    price: q?.price ?? null,
    changePct: q?.changePct ?? null,
    position,
    watchlists: [
      ...(fundRow ? ["Fund watchlist"] : []),
      ...(following.includes(symbol) ? ["Following"] : []),
      ...lists.map((l) => l.name),
    ],
  });
});

module.exports = router;
module.exports.autoMount = true;
