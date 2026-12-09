// E6 next tier: peer valuation strip (FD-13), smart-money convergence (FD-15), thesis KPI drift (FD-18),
// Fama-French regression (FD-3), agent memory browser (FD-35), learning paths (FD-27). Every route needs
// sign-in (deny-by-default in middleware/auth.js, none is public). Nothing here records a trade.
const express = require("express");
const adb = require("../lib/db");
const { requireSignedIn, requireAdmin, logActivity } = require("../middleware/auth");

const router = express.Router();
router.param("symbol", require("../lib/symbol").symbolParam);
const wrap = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { if (!e.status) console.error("[e6]", e); res.status(e.status || 500).json({ error: e.status ? e.message : "Something went wrong. Try again." }); } };
const int = (v, d, lo, hi) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };

router.get("/peers/:symbol", requireSignedIn, wrap(async (req, res) => {
  res.json(await require("../lib/peers").forSymbol(req.params.symbol, { n: int(req.query.n, 5, 4, 6) }));
}));

router.get("/signals/convergence", requireSignedIn, wrap(async (req, res) => {
  res.json(await require("../lib/convergence").build({ days: int(req.query.days, 90, 7, 180), minSources: int(req.query.min, 2, 2, 3) }));
}));

router.get("/thesis-drift", requireSignedIn, wrap(async (req, res) => {
  res.json(await require("../lib/kpiDrift").build());
}));

router.get("/fama-french", requireSignedIn, wrap(async (req, res) => {
  const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || "")) ? String(req.query.from) : null;
  res.json(await require("../lib/factorModel").analyse({ from }));
}));

// ---- Agent memory browser (FD-35): read-only; admins can delete an entry, and the delete is logged ----
const MEMORY_SQL = `SELECT m.id, m.scope, m.scopeKey, m.kind, m.text, m.status, m.confidence, m.asOf, m.sourceUrl, m.createdAt, m.pinned,
  a.name AS agent, mem.name AS member FROM agent_memory m LEFT JOIN agents a ON a.id = m.createdByAgent LEFT JOIN members mem ON mem.id = m.createdByMember`;
const BOARD_SQL = `SELECT b.id, b.kind, b.topic, b.symbol, b.payload, b.status, b.createdAt, fa.name AS fromAgent, ta.name AS toAgent
  FROM agent_messages b LEFT JOIN agents fa ON fa.id = b.fromAgentId LEFT JOIN agents ta ON ta.id = b.toAgentId`;

router.get("/agent-memory", requireSignedIn, wrap(async (req, res) => {
  const table = req.query.table === "blackboard" ? "blackboard" : "memory";
  const q = String(req.query.q || "").trim().slice(0, 100);
  const limit = int(req.query.limit, 50, 1, 200), offset = int(req.query.offset, 0, 0, 100000);
  const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  let rows, total;
  if (table === "memory") {
    // Another member's private (member-scope) entries are never shown, not even to admins.
    const where = ["(m.scope != 'member' OR m.scopeKey = ?)"], args = [String(req.member.id)];
    if (q) { where.push("(m.text LIKE ? ESCAPE '\\' OR m.scopeKey LIKE ? ESCAPE '\\')"); args.push(like, like); }
    if (req.query.status) { where.push("m.status = ?"); args.push(String(req.query.status)); }
    total = Number((await adb.one(`SELECT COUNT(*) AS n FROM agent_memory m WHERE ${where.join(" AND ")}`, args)).n);
    rows = await adb.many(`${MEMORY_SQL} WHERE ${where.join(" AND ")} ORDER BY m.id DESC LIMIT ? OFFSET ?`, [...args, limit, offset]);
  } else {
    const where = ["1 = 1"], args = [];
    if (q) { where.push("(b.payload LIKE ? ESCAPE '\\' OR b.topic LIKE ? ESCAPE '\\' OR b.symbol LIKE ? ESCAPE '\\')"); args.push(like, like, like); }
    if (req.query.status) { where.push("b.status = ?"); args.push(String(req.query.status)); }
    total = Number((await adb.one(`SELECT COUNT(*) AS n FROM agent_messages b WHERE ${where.join(" AND ")}`, args)).n);
    rows = await adb.many(`${BOARD_SQL} WHERE ${where.join(" AND ")} ORDER BY b.id DESC LIMIT ? OFFSET ?`, [...args, limit, offset]);
  }
  res.json({ table, rows, total, limit, offset, canDelete: !!req.member.isAdmin, source: "Agent memory and blackboard tables", asOf: rows[0]?.createdAt || null });
}));

router.delete("/agent-memory/:table/:id", requireSignedIn, requireAdmin, wrap(async (req, res) => {
  const table = req.params.table === "blackboard" ? "agent_messages" : req.params.table === "memory" ? "agent_memory" : null;
  const id = Number(req.params.id);
  if (!table || !Number.isInteger(id) || id < 1) return res.status(400).json({ error: "Pick a memory or blackboard entry to delete." });
  const row = await adb.one(`SELECT * FROM ${table} WHERE id = ?`, [id]);
  if (!row) return res.status(404).json({ error: "That entry is already gone." });
  if (table === "agent_memory" && row.scope === "member" && row.scopeKey !== String(req.member.id)) return res.status(403).json({ error: "A member's private entries can only be removed by that member." });
  await adb.run(`DELETE FROM ${table} WHERE id = ?`, [id]);
  await logActivity(req, "agentMemory.delete", { table: req.params.table, id, kind: row.kind, scope: row.scope || null, symbol: row.symbol || row.scopeKey || null, text: String(row.text || row.payload || "").slice(0, 300) });
  res.json({ ok: true, id });
}));

// ---- Learning paths (FD-27) ----
router.get("/learn/paths", requireSignedIn, wrap(async (req, res) => {
  const lp = require("../lib/learnPaths");
  res.json({ paths: await lp.forMember(req.member.id), ...(req.member.isAdmin ? { members: (await lp.allMembers()).members } : {}) });
}));
router.put("/learn/paths/:path/:lesson", requireSignedIn, wrap(async (req, res) => {
  const lp = require("../lib/learnPaths");
  await lp.setDone(req.member.id, req.params.path, req.params.lesson, req.body?.done !== false);
  res.json({ paths: await lp.forMember(req.member.id) });
}));

module.exports = router;
