// E4: meetings and minutes (FD-24), idea pipeline (FD-11), coverage matrix (FD-12), pitch rubric (FD-25),
// decision journal (FD-26). Every route needs sign-in (deny-by-default in middleware/auth.js). Admins and
// members can create meetings; only the author or an admin edits minutes. Nothing here records a trade.
const express = require("express");
const adb = require("../lib/db");
const { requireSignedIn, logActivity } = require("../middleware/auth");
const meetings = require("../lib/meetings");
const desk = require("../lib/ideaDesk");

const router = express.Router();
const fail = (res, e) => res.status(e.status || 500).json({ error: e.status ? e.message : "Something went wrong. Try again." });
const wrap = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { if (!e.status) console.error("[e4]", e); fail(res, e); } };
const num = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

// Load a meeting for editing: 404, or 403 unless author/admin.
async function editable(req, res) {
  const id = num(req.params.id);
  const m = id && await adb.one("SELECT * FROM meetings WHERE id = ?", [id]);
  if (!m) { res.status(404).json({ error: "Meeting not found." }); return null; }
  if (!meetings.canEdit(m, req.member)) { res.status(403).json({ error: "Only the meeting's author or an admin can edit the minutes." }); return null; }
  return m;
}

// ---- Meetings ----
router.get("/meetings", requireSignedIn, wrap(async (req, res) => {
  const rows = await adb.many(`SELECT m.id, m.title, m.meeting_date, m.status, m.created_by,
    (SELECT COUNT(*) FROM meeting_items i WHERE i.meeting_id = m.id) AS items,
    (SELECT COUNT(*) FROM meeting_actions a WHERE a.meeting_id = m.id AND a.status = 'open') AS openActions
    FROM meetings m ORDER BY m.meeting_date DESC, m.id DESC LIMIT 100`);
  res.json(rows.map((r) => ({ ...r, items: Number(r.items), openActions: Number(r.openActions) })));
}));

router.get("/meetings/actions", requireSignedIn, wrap(async (req, res) => {
  const rows = await adb.many(`SELECT a.*, m.title AS meeting_title, m.meeting_date FROM meeting_actions a JOIN meetings m ON m.id = a.meeting_id
    WHERE a.status = 'open' ${req.query.mine ? "AND a.assignee_id = ?" : ""} ORDER BY a.due_date IS NULL, a.due_date, a.id`, req.query.mine ? [req.member.id] : []);
  res.json(rows);
}));

router.get("/meetings/:id", requireSignedIn, wrap(async (req, res) => {
  const m = num(req.params.id) && await meetings.get(num(req.params.id));
  if (!m) return res.status(404).json({ error: "Meeting not found." });
  const members = await adb.many("SELECT id, name FROM members WHERE active = 1 ORDER BY name");
  res.json({ ...m, canEdit: meetings.canEdit(m, req.member), members });
}));

router.post("/meetings", requireSignedIn, wrap(async (req, res) => {
  const m = await meetings.create({ title: req.body?.title, date: req.body?.date }, req.member);
  await logActivity(req, "meeting.create", { id: m.id, date: m.meeting_date });
  res.status(201).json(m);
}));

router.post("/meetings/:id/rebuild", requireSignedIn, wrap(async (req, res) => {
  const m = await editable(req, res); if (!m) return;
  res.json(await meetings.rebuild(m.id));
}));

router.put("/meetings/:id", requireSignedIn, wrap(async (req, res) => {
  const m = await editable(req, res); if (!m) return;
  const b = req.body || {};
  if (b.date !== undefined && !meetings.isDate(b.date)) return res.status(400).json({ error: "Enter the meeting date as YYYY-MM-DD." });
  if (b.status !== undefined && !["planned", "held"].includes(b.status)) return res.status(400).json({ error: "Status must be planned or held." });
  await adb.run("UPDATE meetings SET title = ?, meeting_date = ?, status = ?, notes = ?, updated_at = ? WHERE id = ?",
    [b.title !== undefined ? meetings.clip(b.title, 200) || m.title : m.title, b.date ?? m.meeting_date, b.status ?? m.status, b.notes !== undefined ? meetings.clip(b.notes, 8000) : m.notes, require("../lib/db/time").sqlNow(), m.id]);
  if (b.status === "held" && m.status !== "held") await logActivity(req, "meeting.held", { id: m.id });
  res.json(await meetings.get(m.id));
}));

router.delete("/meetings/:id", requireSignedIn, wrap(async (req, res) => {
  const m = await editable(req, res); if (!m) return;
  await adb.run("DELETE FROM meeting_actions WHERE meeting_id = ?", [m.id]);
  await adb.run("DELETE FROM meeting_items WHERE meeting_id = ?", [m.id]);
  await adb.run("DELETE FROM meetings WHERE id = ?", [m.id]);
  await logActivity(req, "meeting.delete", { id: m.id });
  res.json({ ok: true });
}));

router.post("/meetings/:id/items", requireSignedIn, wrap(async (req, res) => {
  const m = await editable(req, res); if (!m) return;
  await meetings.addCustomItem(m.id, req.body || {});
  res.status(201).json(await meetings.get(m.id));
}));

router.put("/meetings/:id/items/:itemId", requireSignedIn, wrap(async (req, res) => {
  const m = await editable(req, res); if (!m) return;
  await meetings.updateItem(m.id, num(req.params.itemId), req.body || {});
  res.json(await meetings.get(m.id));
}));

router.delete("/meetings/:id/items/:itemId", requireSignedIn, wrap(async (req, res) => {
  const m = await editable(req, res); if (!m) return;
  await adb.run("DELETE FROM meeting_items WHERE id = ? AND meeting_id = ?", [num(req.params.itemId), m.id]);
  res.json(await meetings.get(m.id));
}));

router.post("/meetings/:id/actions", requireSignedIn, wrap(async (req, res) => {
  const m = await editable(req, res); if (!m) return;
  await meetings.addAction(m.id, req.body || {}, req.member);
  res.status(201).json(await meetings.get(m.id));
}));

// The author, an admin, or the person it is assigned to can tick an action off.
router.put("/meetings/:id/actions/:actionId", requireSignedIn, wrap(async (req, res) => {
  const mid = num(req.params.id);
  const m = mid && await adb.one("SELECT * FROM meetings WHERE id = ?", [mid]);
  const a = m && await adb.one("SELECT * FROM meeting_actions WHERE id = ? AND meeting_id = ?", [num(req.params.actionId), mid]);
  if (!a) return res.status(404).json({ error: "Action item not found." });
  const mine = a.assignee_id != null && a.assignee_id === req.member.id;
  if (!meetings.canEdit(m, req.member) && !mine) return res.status(403).json({ error: "Only the meeting's author, an admin or the assignee can change this action." });
  const b = req.body || {};
  if (b.dueDate && !meetings.isDate(b.dueDate)) return res.status(400).json({ error: "Enter the due date as YYYY-MM-DD." });
  if (b.status !== undefined && !["open", "done"].includes(b.status)) return res.status(400).json({ error: "Status must be open or done." });
  const status = b.status ?? a.status;
  await adb.run("UPDATE meeting_actions SET status = ?, due_date = ?, done_at = ? WHERE id = ?",
    [status, b.dueDate !== undefined ? b.dueDate || null : a.due_date, status === "done" ? (a.done_at || require("../lib/db/time").sqlNow()) : null, a.id]);
  res.json(await meetings.get(mid));
}));

// ---- Idea pipeline ----
router.get("/ideas/pipeline", requireSignedIn, wrap(async (req, res) => res.json(await desk.pipeline())));
router.post("/ideas/pipeline/move", requireSignedIn, wrap(async (req, res) => {
  const r = await desk.moveIdea({ symbol: req.body?.symbol, stage: req.body?.stage === undefined ? undefined : req.body.stage, note: req.body?.note }, req.member);
  if (!r.unchanged) await logActivity(req, "idea.move", r);
  res.json(r);
}));

// ---- Coverage ----
router.get("/coverage", requireSignedIn, wrap(async (req, res) => {
  const d = Number(req.query.staleDays);
  const out = await desk.coverage({ staleDays: Number.isFinite(d) && d >= 7 && d <= 730 ? d : desk.STALE_DAYS });
  // ?sector=Technology,Energy (a member's "my sectors"): same classification as Allocation.
  const want = String(req.query.sector || "").split(",").map((x) => x.trim()).filter(Boolean);
  if (want.length) {
    const { filterBySector } = require("../lib/sectors");
    const sectorOf = Object.fromEntries(out.rows.map((r) => [r.symbol, r.sector]));
    out.rows = filterBySector(out.rows, sectorOf, want);
    out.sectors = out.sectors.filter((x) => want.some((w) => w.toLowerCase() === x.sector.toLowerCase()));
    out.totals = { holdings: out.rows.length, uncovered: out.rows.filter((r) => r.uncovered).length, stale: out.rows.filter((r) => r.stale).length, noOwner: out.rows.filter((r) => !r.owner).length };
    out.filteredSectors = want;
  }
  res.json(out);
}));
router.put("/coverage", requireSignedIn, wrap(async (req, res) => res.json(await desk.setCoverage(req.body || {}, req.member))));
router.put("/coverage/owner", requireSignedIn, wrap(async (req, res) => res.json(await desk.setOwner(req.body || {}, req.member))));
router.post("/coverage/mark-reviewed", requireSignedIn, wrap(async (req, res) => res.json(await desk.markHoldingReviewed(req.body?.symbol, req.member))));
router.post("/coverage/reviewed", requireSignedIn, wrap(async (req, res) => res.json(await desk.markReviewed(req.body?.symbol, req.member))));

// ---- Pitch rubric ----
router.get("/pitches/:id/rubric", requireSignedIn, wrap(async (req, res) => res.json(await desk.getRubric(num(req.params.id), req.member))));
router.put("/pitches/:id/rubric", requireSignedIn, wrap(async (req, res) => res.json(await desk.saveRubric(num(req.params.id), req.body || {}, req.member))));

// ---- Decision journal ----
router.get("/journal", requireSignedIn, wrap(async (req, res) => res.json(await desk.listJournal())));
router.post("/journal", requireSignedIn, wrap(async (req, res) => res.status(201).json(await desk.addJournal(req.body || {}, req.member))));
router.put("/journal/:id", requireSignedIn, wrap(async (req, res) => res.json(await desk.updateJournal(num(req.params.id), req.body || {}, req.member))));
router.delete("/journal/:id", requireSignedIn, wrap(async (req, res) => { await desk.deleteJournal(num(req.params.id), req.member); res.json({ ok: true }); }));

module.exports = router;
