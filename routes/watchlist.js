const express = require("express");
const adb = require("../lib/db");
const { sqlNow } = require("../lib/db/time");
const { requireSignedIn } = require("../middleware/auth");

const router = express.Router();

router.get("/watchlist", async (req, res) => {
  res.json(await adb.many("SELECT * FROM watchlist ORDER BY addedAt DESC"));
});

router.post("/watchlist", requireSignedIn, async (req, res) => {
  const { symbol, note, sourcedFrom } = req.body || {};
  if (!symbol) return res.status(400).json({ error: "symbol is required." });
  try {
    // Same pre-check as routes/positions.js, so a duplicate doesn't poison the cached sqlite statement.
    if (await adb.one("SELECT 1 AS x FROM watchlist WHERE symbol = ?", [symbol.toUpperCase().trim()])) {
      return res.status(409).json({ error: `${symbol} is already on the watchlist.` });
    }
    const row = await adb.one(`
      INSERT INTO watchlist (symbol, note, sourcedFrom, addedAt)
      VALUES (@symbol, @note, @sourcedFrom, @now)
      RETURNING *
    `, {
      now: sqlNow(),
      symbol: symbol.toUpperCase().trim(),
      note: note || "",
      sourcedFrom: sourcedFrom || "",
    });
    res.status(201).json(row);
  } catch (e) {
    if (String(e).includes("UNIQUE")) {
      return res.status(409).json({ error: `${symbol} is already on the watchlist.` });
    }
    res.status(500).json({ error: "Could not add to watchlist." });
  }
});

router.delete("/watchlist/:id", requireSignedIn, async (req, res) => {
  const info = await adb.run("DELETE FROM watchlist WHERE id = ?", [req.params.id]);
  if (info.changes === 0) return res.status(404).json({ error: "Not found." });
  res.status(204).end();
});

module.exports = router;
