const express = require("express");
const adb = require("../lib/db");
const { sqlNow } = require("../lib/db/time");
const { requireSignedIn } = require("../middleware/auth");
const { cleanNote } = require("../lib/notes");

const router = express.Router();
const intId = (v) => (Number.isSafeInteger(Number(v)) ? Number(v) : -1); // a non-numeric id matches nothing (Postgres would throw)

const shape = (n, me) => ({
  ...n, tags: (() => { try { return JSON.parse(n.tags); } catch { return []; } })(),
  pinned: !!n.pinned, mine: n.memberId === me.id,
});
const SELECT = "SELECT n.*, m.name AS authorName FROM notes n JOIN members m ON m.id = n.memberId";

// Notes you can see: your own plus ones others shared with the club. Filters: symbol, scope
// (mine | club | all), q (searches body, quote, ticker, page title), tag.
router.get("/notes", requireSignedIn, async (req, res) => {
  const me = req.member;
  const where = [], args = [];
  const scope = ["mine", "club"].includes(req.query.scope) ? req.query.scope : "all";
  if (scope === "mine") { where.push("n.memberId = ?"); args.push(me.id); }
  else if (scope === "club") { where.push("n.visibility = 'club'"); }
  else { where.push("(n.memberId = ? OR n.visibility = 'club')"); args.push(me.id); }
  if (req.query.symbol) { where.push("n.symbol = ?"); args.push(String(req.query.symbol).toUpperCase()); }
  if (req.query.q) {
    const like = `%${String(req.query.q).slice(0, 100).replace(/[%_]/g, "\\$&")}%`;
    where.push("(lower(n.body) LIKE lower(?) ESCAPE '\\' OR lower(n.quote) LIKE lower(?) ESCAPE '\\' OR lower(n.symbol) LIKE lower(?) ESCAPE '\\' OR lower(n.pageTitle) LIKE lower(?) ESCAPE '\\')");
    args.push(like, like, like, like);
  }
  if (req.query.tag) { where.push("lower(n.tags) LIKE lower(?)"); args.push(`%"${String(req.query.tag).toLowerCase().replace(/[^a-z0-9\-]/g, "")}"%`); }
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
  const rows = await adb.many(`${SELECT} WHERE ${where.join(" AND ")} ORDER BY (CASE WHEN n.memberId = ? AND n.pinned = 1 THEN 1 ELSE 0 END) DESC, n.updatedAt DESC LIMIT ?`, [...args, me.id, limit]);
  res.json(rows.map((n) => shape(n, me)));
});

// How many notes you can see per ticker (for the little note markers next to tickers).
router.get("/notes/symbols", requireSignedIn, async (req, res) => {
  const rows = await adb.many(`SELECT symbol, SUM(CASE WHEN memberId = ? THEN 1 ELSE 0 END) AS mine, COUNT(*) AS total FROM notes
    WHERE symbol IS NOT NULL AND (memberId = ? OR visibility = 'club') GROUP BY symbol`, [req.member.id, req.member.id]);
  res.json(Object.fromEntries(rows.map((r) => [r.symbol, { mine: r.mine, total: r.total }])));
});

router.post("/notes", requireSignedIn, async (req, res) => {
  let n;
  try { n = cleanNote(req.body || {}); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  const { id: newId } = await adb.one(`INSERT INTO notes (memberId, symbol, pageRef, pageTitle, quote, body, tags, visibility, pinned)
    VALUES (@memberId, @symbol, @pageRef, @pageTitle, @quote, @body, @tags, @visibility, @pinned) RETURNING id`, { memberId: req.member.id, ...n });
  if (n.visibility === "club") await require("../lib/feed/activity").noteShared({ ...n, memberId: req.member.id }, req.member);
  res.status(201).json(shape(await adb.one(`${SELECT} WHERE n.id = ?`, [newId]), req.member));
});

const own = async (req, res) => {
  const n = await adb.one("SELECT * FROM notes WHERE id = ?", [intId(req.params.id)]);
  if (!n || (n.memberId !== req.member.id && n.visibility !== "club")) { res.status(404).json({ error: "Note not found." }); return null; }
  return n;
};

// Only the author edits a note.
router.put("/notes/:id", requireSignedIn, async (req, res) => {
  const n = await own(req, res);
  if (!n) return;
  if (n.memberId !== req.member.id) return res.status(403).json({ error: "Only the author can edit this note." });
  let patch;
  try { patch = cleanNote(req.body || {}, { partial: true }); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  const merged = { ...n, ...patch };
  if (!String(merged.body).trim() && !merged.quote) return res.status(400).json({ error: "A note can't be empty." });
  await adb.run(`UPDATE notes SET symbol=@symbol, pageRef=@pageRef, pageTitle=@pageTitle, quote=@quote, body=@body, tags=@tags,
    visibility=@visibility, pinned=@pinned, updatedAt=@now WHERE id=@id`, { ...merged, now: sqlNow() });
  if (merged.visibility === "club" && n.visibility !== "club") await require("../lib/feed/activity").noteShared(merged, req.member);
  res.json(shape(await adb.one(`${SELECT} WHERE n.id = ?`, [n.id]), req.member));
});

// The author deletes; admins can also remove a note shared with the club (moderation).
router.delete("/notes/:id", requireSignedIn, async (req, res) => {
  const n = await own(req, res);
  if (!n) return;
  if (n.memberId !== req.member.id && !req.member.isAdmin) return res.status(403).json({ error: "Only the author can delete this note." });
  await adb.run("DELETE FROM notes WHERE id = ?", [n.id]);
  res.status(204).end();
});

module.exports = router;
