const express = require("express");
const crypto = require("crypto");
const adb = require("../lib/db");
const { requireSignedIn, requireAdmin, logActivity, publicMember } = require("../middleware/auth");
const { createInvite } = require("./auth");
const { getSettings, setSettings, OPTIONAL } = require("../lib/settings");
const benchmarks = require("../lib/benchmarks");

const router = express.Router();

// ---- Settings (investment policy, voting rules, cash, benchmark) ----

router.get("/settings", async (req, res) => {
  const s = await getSettings();
  res.json({ ...s, benchmarkLabel: benchmarks.label(s.benchmark) });
});

// Catalogue of benchmark presets for pickers.
router.get("/benchmarks",  (req, res) => {
  res.json({ presets: benchmarks.PRESETS.map((g) => ({ group: g.group, items: g.items.map(([value, name]) => ({ value, name })) })) });
});

// Cash is part of the real fund (portfolio managers); everything else here is fund policy (admins).
router.put("/settings", requireSignedIn, async (req, res) => {
  const patch = req.body || {};
  const keys = Object.keys(patch);
  if (keys.includes("cash") && !req.member.canTrade) return res.status(403).json({ error: "Only portfolio managers can change cash.", code: "trader_required" });
  if (keys.some((k) => k !== "cash") && !req.member.isAdmin) return res.status(403).json({ error: "Only admins can change fund settings.", code: "admin_required" });
  for (const [k, v] of Object.entries(patch)) {
    if (OPTIONAL.has(k) && (v === null || v === "")) { patch[k] = null; continue; } // "not set"
    if (k !== "benchmark" && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) {
      return res.status(400).json({ error: `${k} must be a non-negative number.` });
    }
  }
  if (patch.benchmark !== undefined) {
    try { patch.benchmark = benchmarks.normalize(patch.benchmark); } catch (e) { return res.status(400).json({ error: e.message }); }
  }
  const out = await setSettings(patch);
  // A cash setting records the last ledger id, so "Reconcile cash" counts exactly the entries after it
  // (timestamps have 1 s resolution and can tie with an entry written in the same second).
  const detail = patch.cash !== undefined ? { ...patch, ledgerTxId: (await adb.one("SELECT MAX(id) AS id FROM transactions"))?.id || 0 } : patch;
  await logActivity(req, "settings.update", detail);
  res.json(out);
});

// ---- Members (admin) ----

const memberRow = async (id) => await adb.one("SELECT * FROM members WHERE id = ?", [id]);
const adminView = (m) => ({ ...publicMember(m), aiGranted: !!m.canUseAi, active: !!m.active, createdAt: m.createdAt, lastSeenAt: m.lastSeenAt || null, hasPassword: !!m.passwordHash });
const normEmail = (e) => String(e || "").trim().toLowerCase();

// Signed-in members see who's in the club (names, titles); admins also see emails and access.
router.get("/members", requireSignedIn, async (req, res) => {
  const rows = await adb.many("SELECT * FROM members ORDER BY active DESC, name");
  res.json(rows.map((m) => (req.member.isAdmin ? adminView(m) : { id: m.id, name: m.name, title: m.role || "", active: !!m.active })));
});

// Permanently delete an account (e.g. a test account, or a duplicate) so the person can sign up
// fresh. Their notes, chat messages, votes, paper trades, lists and alerts go with it; pitches
// they wrote stay (under their name) since the club voted on them. For someone leaving the
// club, "Mark alumni" is the right choice instead: it keeps their record.
router.delete("/members/:id", requireAdmin, async (req, res) => {
  const m = await memberRow(req.params.id);
  if (!m) return res.status(404).json({ error: "Member not found." });
  if (m.id === req.member.id) return res.status(400).json({ error: "You can't delete your own account." });
  const otherAdmins = (await adb.one("SELECT COUNT(*) AS c FROM members WHERE isAdmin = 1 AND active = 1 AND id != ?", [m.id])).c;
  if (m.isAdmin && m.active && otherAdmins === 0) return res.status(400).json({ error: "The club needs at least one active admin." });
  await adb.tx(async (t) => {
    const msgIds = (await t.many("SELECT id FROM chat_messages WHERE memberId = ?", [m.id])).map((r) => r.id);
    for (const id of msgIds) await t.run("DELETE FROM chat_reactions WHERE messageId = ?", [id]);
    await t.run("DELETE FROM chat_messages WHERE memberId = ?", [m.id]);
    await t.run("DELETE FROM chat_images WHERE memberId = ?", [m.id]);
    await t.run("DELETE FROM paper_trades WHERE memberId = ?", [m.id]);
    await t.run("UPDATE watchlist_items SET addedBy = NULL WHERE addedBy = ?", [m.id]);
    await t.run("UPDATE pitches SET authorId = NULL WHERE authorId = ?", [m.id]);
    await t.run("DELETE FROM members WHERE id = ?", [m.id]); // sessions, notes, votes, prefs, lists, alerts cascade
  });
  await logActivity(req, "member.delete", { id: m.id, name: m.name, email: m.email });
  res.status(204).end();
});

// Add a member and get their one-time invite link (the admin sends it to them).
router.post("/members", requireAdmin, async (req, res) => {
  const { name, email, title = "Analyst", isAdmin = false, canTrade = false, canUseAi = false } = req.body || {};
  const e = normEmail(email);
  if (!String(name || "").trim()) return res.status(400).json({ error: "Name is required." });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return res.status(400).json({ error: "Enter a valid email." });
  try {
    const { id } = await adb.one("INSERT INTO members (name, role, pinHash, email, isAdmin, canTrade, canUseAi) VALUES (?, ?, '', ?, ?, ?, ?) RETURNING id", [String(name).trim().slice(0, 80), String(title).trim().slice(0, 60), e, isAdmin ? 1 : 0, canTrade ? 1 : 0, canUseAi ? 1 : 0]);
    await logActivity(req, "member.add", { id, name: String(name).trim(), isAdmin: !!isAdmin, canTrade: !!canTrade, canUseAi: !!canUseAi });
    res.status(201).json({ member: adminView(await memberRow(id)), inviteToken: await createInvite(id, req.member.id) });
  } catch (err) {
    if (String(err).includes("UNIQUE")) return res.status(409).json({ error: "A member with that name or email already exists." });
    throw err;
  }
});

router.put("/members/:id", requireAdmin, async (req, res) => {
  const m = await memberRow(req.params.id);
  if (!m) return res.status(404).json({ error: "Member not found." });
  const b = req.body || {};
  const next = {
    name: b.name !== undefined ? String(b.name).trim().slice(0, 80) : m.name,
    title: b.title !== undefined ? String(b.title).trim().slice(0, 60) : m.role,
    email: b.email !== undefined ? normEmail(b.email) : m.email,
    isAdmin: b.isAdmin !== undefined ? (b.isAdmin ? 1 : 0) : m.isAdmin,
    canTrade: b.canTrade !== undefined ? (b.canTrade ? 1 : 0) : m.canTrade,
    canUseAi: b.canUseAi !== undefined ? (b.canUseAi ? 1 : 0) : m.canUseAi,
    active: b.active !== undefined ? (b.active ? 1 : 0) : m.active,
  };
  if (!next.name) return res.status(400).json({ error: "Name is required." });
  if (next.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.email)) return res.status(400).json({ error: "Enter a valid email." });
  // Never leave the club without an active admin, and don't lock yourself out by accident.
  const otherAdmins = (await adb.one("SELECT COUNT(*) AS c FROM members WHERE isAdmin = 1 AND active = 1 AND id != ?", [m.id])).c;
  if ((!next.isAdmin || !next.active) && m.isAdmin && m.active && otherAdmins === 0) return res.status(400).json({ error: "The club needs at least one active admin. Make someone else an admin first." });
  if (m.id === req.member.id && !next.active) return res.status(400).json({ error: "You can't deactivate your own account." });
  try {
    await adb.run("UPDATE members SET name = ?, role = ?, email = ?, isAdmin = ?, canTrade = ?, canUseAi = ?, active = ? WHERE id = ?", [next.name, next.title, next.email, next.isAdmin, next.canTrade, next.canUseAi, next.active, m.id]);
  } catch (err) {
    if (String(err).includes("UNIQUE")) return res.status(409).json({ error: "A member with that name or email already exists." });
    throw err;
  }
  // Deactivating (e.g. a graduating member) signs them out everywhere.
  if (!next.active) await adb.run("DELETE FROM member_sessions WHERE memberId = ?", [m.id]);
  await logActivity(req, "member.update", { id: m.id, name: next.name, changes: Object.keys(b) });
  res.json(adminView(await memberRow(m.id)));
});

// A fresh one-time link: for someone who never set a password, or who forgot it.
router.post("/members/:id/invite", requireAdmin, async (req, res) => {
  const m = await memberRow(req.params.id);
  if (!m || !m.active) return res.status(404).json({ error: "Active member not found." });
  await logActivity(req, "member.invite", { id: m.id, name: m.name });
  res.json({ inviteToken: await createInvite(m.id, req.member.id) });
});

// ---- Activity log (who changed the fund, members and settings) ----

router.get("/activity", requireSignedIn, async (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  res.json((await adb.many("SELECT id, memberName, action, detail, at FROM activity_log ORDER BY id DESC LIMIT ?", [limit]))
    .map((r) => ({ ...r, detail: (() => { try { return JSON.parse(r.detail); } catch { return {}; } })() })));
});

module.exports = router;
