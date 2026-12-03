const express = require("express");
const adb = require("../lib/db");
const { sqlNow } = require("../lib/db/time");
const { requireSignedIn } = require("../middleware/auth");
const { TYPES } = require("../lib/notify");

const router = express.Router();
const intId = (v) => (Number.isSafeInteger(Number(v)) ? Number(v) : -1); // a non-numeric id matches nothing (Postgres would throw)

router.get("/notifications", requireSignedIn, async (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
  const before = Number(req.query.before) || null;
  const rows = before
    ? await adb.many("SELECT * FROM notifications WHERE memberId = ? AND id < ? ORDER BY id DESC LIMIT ?", [req.member.id, before, limit])
    : await adb.many("SELECT * FROM notifications WHERE memberId = ? ORDER BY id DESC LIMIT ?", [req.member.id, limit]);
  const unread = (await adb.one("SELECT COUNT(*) AS c FROM notifications WHERE memberId = ? AND readAt IS NULL", [req.member.id])).c;
  res.json({ items: rows, unread, hasMore: rows.length === limit, types: TYPES });
});

// Mark read: one id, or everything (all: true).
router.post("/notifications/read", requireSignedIn, async (req, res) => {
  if (req.body?.all) await adb.run("UPDATE notifications SET readAt = ? WHERE memberId = ? AND readAt IS NULL", [sqlNow(), req.member.id]);
  else {
    const id = Number(req.body?.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Pass an id or all: true." });
    await adb.run("UPDATE notifications SET readAt = ? WHERE id = ? AND memberId = ? AND readAt IS NULL", [sqlNow(), id, req.member.id]);
  }
  res.json({ unread: (await adb.one("SELECT COUNT(*) AS c FROM notifications WHERE memberId = ? AND readAt IS NULL", [req.member.id])).c });
});

router.delete("/notifications/:id", requireSignedIn, async (req, res) => {
  const info = await adb.run("DELETE FROM notifications WHERE id = ? AND memberId = ?", [intId(req.params.id), req.member.id]);
  if (!info.changes) return res.status(404).json({ error: "Notification not found." });
  res.status(204).end();
});

module.exports = router;
