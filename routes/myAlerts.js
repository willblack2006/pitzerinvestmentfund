const express = require("express");
const adb = require("../lib/db");
const { requireSignedIn } = require("../middleware/auth");
const { cleanAlert, MAX_PER_MEMBER } = require("../lib/memberAlerts");

const router = express.Router();
const intId = (v) => (Number.isSafeInteger(Number(v)) ? Number(v) : -1); // a non-numeric id matches nothing (Postgres would throw)
const mine = async (req, id) => await adb.one("SELECT * FROM member_alerts WHERE id = ? AND memberId = ?", [intId(id), req.member.id]);

router.get("/my-alerts", requireSignedIn, async (req, res) => {
  const sym = String(req.query.symbol || "").toUpperCase();
  const rows = sym
    ? await adb.many("SELECT * FROM member_alerts WHERE memberId = ? AND symbol = ? ORDER BY active DESC, id DESC", [req.member.id, sym])
    : await adb.many("SELECT * FROM member_alerts WHERE memberId = ? ORDER BY active DESC, symbol, id DESC", [req.member.id]);
  res.json(rows);
});

router.post("/my-alerts", requireSignedIn, async (req, res) => {
  let a;
  try { a = cleanAlert(req.body || {}); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  if ((await adb.one("SELECT COUNT(*) AS c FROM member_alerts WHERE memberId = ?", [req.member.id])).c >= MAX_PER_MEMBER) {
    return res.status(400).json({ error: `You can have up to ${MAX_PER_MEMBER} alerts; delete some first.` });
  }
  const { id } = await adb.one("INSERT INTO member_alerts (memberId, symbol, kind, value, note) VALUES (?, ?, ?, ?, ?) RETURNING id", [req.member.id, a.symbol, a.kind, a.value, a.note || ""]);
  res.status(201).json(await mine(req, id));
});

// Edit, pause or re-arm (active: true turns a fired alert back on).
router.put("/my-alerts/:id", requireSignedIn, async (req, res) => {
  const cur = await mine(req, req.params.id);
  if (!cur) return res.status(404).json({ error: "Alert not found." });
  let a;
  try { a = cleanAlert({ kind: cur.kind, ...req.body }, { partial: true }); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  const next = { ...cur, ...a };
  if (req.body?.active !== undefined) next.active = req.body.active ? 1 : 0;
  await adb.run("UPDATE member_alerts SET symbol = ?, kind = ?, value = ?, note = ?, active = ? WHERE id = ?", [next.symbol, next.kind, next.value, next.note, next.active, cur.id]);
  res.json(await mine(req, cur.id));
});

router.delete("/my-alerts/:id", requireSignedIn, async (req, res) => {
  const info = await adb.run("DELETE FROM member_alerts WHERE id = ? AND memberId = ?", [intId(req.params.id), req.member.id]);
  if (!info.changes) return res.status(404).json({ error: "Alert not found." });
  res.status(204).end();
});

module.exports = router;
