const express = require("express");
const adb = require("../lib/db");
const { sqlNow } = require("../lib/db/time");
const { requireTrader } = require("../middleware/auth");
const { fundChanged } = require("../lib/events");

const router = express.Router();

router.get("/positions", async (req, res) => {
  const rows = await adb.many("SELECT * FROM positions ORDER BY symbol ASC");
  res.json(rows);
});

router.post("/positions", requireTrader, async (req, res) => {
  const { symbol, shares, lastPrice, avgCost, totalCost, marketValue, divIncome, notes } = req.body || {};
  if (!symbol || typeof shares !== "number" || !(shares > 0)) {
    return res.status(400).json({ error: "A ticker and a positive share count are required." });
  }
  try {
    // Check first, besides the UNIQUE catch below: a statement that threw stays unusable in the cached
    // sqlite driver (see P1-05 report), so keep the common duplicate from reaching the database error.
    if (await adb.one("SELECT 1 AS x FROM positions WHERE symbol = ?", [symbol.toUpperCase().trim()])) {
      return res.status(409).json({ error: `Position ${symbol} already exists.` });
    }
    const row = await adb.one(`
      INSERT INTO positions (symbol, shares, lastPrice, avgCost, totalCost, marketValue, divIncome, notes, updatedAt)
      VALUES (@symbol, @shares, @lastPrice, @avgCost, @totalCost, @marketValue, @divIncome, @notes, @now)
      RETURNING *
    `, {
      now: sqlNow(),
      symbol: symbol.toUpperCase().trim(),
      shares,
      lastPrice: lastPrice || 0,
      avgCost: avgCost || 0,
      totalCost: totalCost || 0,
      marketValue: marketValue || 0,
      divIncome: divIncome || 0,
      notes: notes || "",
    });
    await fundChanged(req, "position.add", { symbol: row.symbol, shares: row.shares });
    res.status(201).json(row);
  } catch (e) {
    if (String(e).includes("UNIQUE")) {
      return res.status(409).json({ error: `Position ${symbol} already exists.` });
    }
    res.status(500).json({ error: "Could not add position." });
  }
});

router.put("/positions/:id", requireTrader, async (req, res) => {
  const existing = await adb.one("SELECT * FROM positions WHERE id = ?", [req.params.id]);
  if (!existing) return res.status(404).json({ error: "Position not found." });

  const merged = { ...existing, ...req.body };
  if (typeof merged.shares !== "number" || !(merged.shares > 0)) {
    return res.status(400).json({ error: "Shares must be a positive number." });
  }
  await adb.run(`
    UPDATE positions SET
      symbol = @symbol, shares = @shares, lastPrice = @lastPrice, avgCost = @avgCost,
      totalCost = @totalCost, marketValue = @marketValue, divIncome = @divIncome,
      notes = @notes, updatedAt = @now
    WHERE id = @id
  `, {
    symbol: String(merged.symbol).toUpperCase().trim(), shares: merged.shares, lastPrice: merged.lastPrice, avgCost: merged.avgCost,
    totalCost: merged.totalCost, marketValue: merged.marketValue, divIncome: merged.divIncome, notes: merged.notes,
    now: sqlNow(), id: req.params.id,
  });

  const row = await adb.one("SELECT * FROM positions WHERE id = ?", [req.params.id]);
  await fundChanged(req, "position.edit", { symbol: row.symbol, shares: row.shares, previousShares: existing.shares, fields: Object.keys(req.body || {}) });
  res.json(row);
});

router.delete("/positions/:id", requireTrader, async (req, res) => {
  const existing = await adb.one("SELECT * FROM positions WHERE id = ?", [req.params.id]);
  if (!existing) return res.status(404).json({ error: "Position not found." });
  await adb.run("DELETE FROM positions WHERE id = ?", [existing.id]);
  await fundChanged(req, "position.delete", { symbol: existing.symbol, shares: existing.shares });
  res.status(204).end();
});

module.exports = router;
