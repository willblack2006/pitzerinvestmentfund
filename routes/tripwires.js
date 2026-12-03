const express = require("express");
const adb = require("../lib/db");
const { sqlNow } = require("../lib/db/time");
const { requireSignedIn } = require("../middleware/auth");
const { KINDS, check } = require("../lib/tripwires");

const router = express.Router();
const intId = (v) => (Number.isSafeInteger(Number(v)) ? Number(v) : -1); // a non-numeric id matches nothing (Postgres would throw)
const bad = (res, msg) => res.status(400).json({ error: msg });

router.get("/tripwires", async (req, res) => {
  const sym = String(req.query.symbol || "").toUpperCase();
  await check().catch(() => {});
  const rows = sym
    ? await adb.many("SELECT * FROM tripwires WHERE symbol = ? AND status != 'resolved' ORDER BY id", [sym])
    : await adb.many("SELECT * FROM tripwires WHERE status != 'resolved' ORDER BY symbol, id");
  res.json(rows);
});

router.post("/tripwires", requireSignedIn, async (req, res) => {
  const b = req.body || {};
  const symbol = String(b.symbol || "").toUpperCase().trim();
  if (!/^[A-Z0-9.\-]{1,10}$/.test(symbol)) return bad(res, "Enter a valid ticker.");
  if (!KINDS.includes(b.kind)) return bad(res, "Pick a tripwire type.");
  const note = String(b.note || "").slice(0, 300);
  let value = null, dueDate = null;
  if (b.kind.startsWith("price_")) {
    value = Number(b.value);
    if (!(value > 0)) return bad(res, "Enter a price above zero.");
  } else if (b.kind === "review_by") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.dueDate || "")) return bad(res, "Pick a review date.");
    dueDate = b.dueDate;
  } else if (!note.trim()) return bad(res, "Describe the condition.");
  const row = await adb.one("INSERT INTO tripwires (symbol, kind, value, dueDate, note, authorId, author) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *", [symbol, b.kind, value, dueDate, note, req.member.id, req.member.name]);
  res.status(201).json(row);
});

// action: "trip" (a custom condition has happened), "reset" (re-arm after a decision), "resolve" (remove).
router.post("/tripwires/:id/:action", requireSignedIn, async (req, res) => {
  const t = await adb.one("SELECT * FROM tripwires WHERE id = ?", [intId(req.params.id)]);
  if (!t) return res.status(404).json({ error: "Tripwire not found." });
  const { action } = req.params;
  if (action === "trip") {
    if (t.status !== "active") return bad(res, "Already tripped.");
    await adb.run("UPDATE tripwires SET status = 'tripped', trippedAt = ?, trippedDetail = ? WHERE id = ?", [sqlNow(), `Marked tripped by ${req.member.name}.`, t.id]);
  } else if (action === "reset") {
    await adb.run("UPDATE tripwires SET status = 'active', trippedAt = NULL, trippedDetail = '' WHERE id = ?", [t.id]);
  } else if (action === "resolve") {
    await adb.run("UPDATE tripwires SET status = 'resolved' WHERE id = ?", [t.id]);
  } else return bad(res, "Unknown action.");
  res.json(await adb.one("SELECT * FROM tripwires WHERE id = ?", [t.id]));
});

module.exports = router;
