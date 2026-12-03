const express = require("express");
const adb = require("../lib/db");
const { sqlNow } = require("../lib/db/time");
const { requireSignedIn } = require("../middleware/auth");
const events = require("../lib/events");
const chat = require("../lib/chat");
const { notify } = require("../lib/notify");

const router = express.Router();
const intId = (v) => (Number.isSafeInteger(Number(v)) ? Number(v) : -1); // a non-numeric id matches nothing (Postgres would throw)

// ---- Shaping messages for the client ----

const nameOf = async (id) => (await adb.one("SELECT name FROM members WHERE id = ?", [id]))?.name || "Former member";

async function shape(m, me) {
  const reactions = (await adb.many("SELECT emoji, COUNT(*) AS count, SUM(CASE WHEN memberId = ? THEN 1 ELSE 0 END) AS mine FROM chat_reactions WHERE messageId = ? GROUP BY emoji", [me.id, m.id]))
    .map((r) => ({ emoji: r.emoji, count: r.count, mine: !!r.mine }));
  let reply = null;
  if (m.replyTo) {
    const p = await adb.one("SELECT id, memberId, body, deletedAt FROM chat_messages WHERE id = ?", [m.replyTo]);
    if (p) reply = { id: p.id, authorName: await nameOf(p.memberId), snippet: p.deletedAt ? "(deleted)" : p.body.slice(0, 120) };
  }
  const deleted = !!m.deletedAt;
  return {
    id: m.id, memberId: m.memberId, authorName: await nameOf(m.memberId),
    body: deleted ? "" : m.body,
    attachment: deleted || !m.attachment ? null : JSON.parse(m.attachment),
    image: deleted || !m.imageId ? null : `/api/chat/images/${m.imageId}`,
    reply, mentions: JSON.parse(m.mentions || "[]"),
    createdAt: m.createdAt, editedAt: m.editedAt, deleted,
    reactions: deleted ? [] : reactions,
    canEdit: chat.canEdit(m, me), canDelete: chat.canDelete(m, me),
  };
}
const byId = async (id) => await adb.one("SELECT * FROM chat_messages WHERE id = ?", [intId(id)]);

// Everyone online gets the same event; each client asks for its own view (canEdit etc.) only
// when it needs it, so the broadcast carries the public parts and the author's id.
async function broadcast(type, m) {
  const view = await shape(m, { id: -1, isAdmin: false });
  delete view.canEdit; delete view.canDelete;
  events.publish(type, view, { membersOnly: true });
}

// ---- Reading ----

// Newest page of messages (before=id loads older ones). Oldest first in the response.
router.get("/chat/messages", requireSignedIn, async (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  const before = Number(req.query.before) || null;
  const rows = before
    ? await adb.many("SELECT * FROM chat_messages WHERE id < ? ORDER BY id DESC LIMIT ?", [before, limit])
    : await adb.many("SELECT * FROM chat_messages ORDER BY id DESC LIMIT ?", [limit]);
  res.json({ messages: await Promise.all(rows.reverse().map((m) => shape(m, req.member))) /* adb-ok */, hasMore: rows.length === limit });
});

router.get("/chat/messages/:id", requireSignedIn, async (req, res) => {
  const m = await byId(req.params.id);
  if (!m) return res.status(404).json({ error: "Message not found." });
  res.json(await shape(m, req.member));
});

router.get("/chat/unread", requireSignedIn, async (req, res) => {
  const last = (await adb.one("SELECT lastReadId FROM chat_reads WHERE memberId = ?", [req.member.id]))?.lastReadId || 0;
  const unread = (await adb.one("SELECT COUNT(*) AS c FROM chat_messages WHERE id > ? AND memberId != ? AND deletedAt IS NULL", [last, req.member.id])).c;
  // mentions is a JSON list like [3,12]; match the exact id (so 1 doesn't match 11).
  const mentions = (await adb.one("SELECT COUNT(*) AS c FROM chat_messages WHERE id > ? AND deletedAt IS NULL AND (',' || replace(replace(mentions, '[', ''), ']', '') || ',') LIKE ?", [last, `%,${req.member.id},%`])).c;
  res.json({ unread, mentions, lastReadId: last, online: events.onlineMemberIds() });
});

router.post("/chat/read", requireSignedIn, async (req, res) => {
  const id = Number(req.body?.lastReadId) || 0;
  await adb.run(`INSERT INTO chat_reads (memberId, lastReadId) VALUES (?, ?)
    ON CONFLICT(memberId) DO UPDATE SET lastReadId = CASE WHEN chat_reads.lastReadId > excluded.lastReadId THEN chat_reads.lastReadId ELSE excluded.lastReadId END`, [req.member.id, id]);
  res.status(204).end();
});

// ---- Writing ----

// At most 10 messages a minute per member (in memory; resets on restart, which is fine).
const recent = new Map();
function rateLimited(memberId) {
  const now = Date.now();
  const list = (recent.get(memberId) || []).filter((t) => now - t < 60e3);
  if (list.length >= 10) return true;
  list.push(now);
  recent.set(memberId, list);
  return false;
}

router.post("/chat/messages", requireSignedIn, async (req, res) => {
  let msg;
  try { msg = chat.cleanMessage(req.body || {}); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  if (msg.imageId && !await adb.one("SELECT 1 FROM chat_images WHERE id = ? AND memberId = ?", [msg.imageId, req.member.id])) return res.status(400).json({ error: "That image wasn't found." });
  if (msg.replyTo && !await byId(msg.replyTo)) return res.status(400).json({ error: "The message you're replying to is gone." });
  if (rateLimited(req.member.id)) return res.status(429).json({ error: "Slow down a little: at most 10 messages a minute." });
  const members = await adb.many("SELECT id, name FROM members WHERE active = 1");
  const mentions = chat.parseMentions(msg.body, members).filter((id) => id !== req.member.id);
  const { id: newId } = await adb.one("INSERT INTO chat_messages (memberId, body, attachment, imageId, replyTo, mentions) VALUES (?, ?, ?, ?, ?, ?) RETURNING id", [req.member.id, msg.body, msg.attachment ? JSON.stringify(msg.attachment) : null, msg.imageId, msg.replyTo, JSON.stringify(mentions)]);
  const m = await byId(newId);
  await broadcast("chat.message", m);
  if (mentions.length) events.publish("chat.mention", { id: m.id, by: req.member.name, snippet: msg.body.slice(0, 140) }, { membersOnly: true, to: mentions });
  if (mentions.length) await notify(mentions, { type: "mention", title: `${req.member.name} mentioned you in the club chat`, body: msg.body.slice(0, 200), link: "#/chat" });
  res.status(201).json(await shape(m, req.member));
});

router.put("/chat/messages/:id", requireSignedIn, async (req, res) => {
  const m = await byId(req.params.id);
  if (!m) return res.status(404).json({ error: "Message not found." });
  if (!chat.canEdit(m, req.member)) return res.status(403).json({ error: "You can only edit your own messages, within 15 minutes." });
  const body = String(req.body?.body ?? "").trim();
  if (body.length > chat.MAX_BODY) return res.status(400).json({ error: `Messages are limited to ${chat.MAX_BODY} characters.` });
  if (!body && !m.attachment && !m.imageId) return res.status(400).json({ error: "A message can't be empty; delete it instead." });
  const members = await adb.many("SELECT id, name FROM members WHERE active = 1");
  await adb.run("UPDATE chat_messages SET body = ?, mentions = ?, editedAt = ? WHERE id = ?", [body, JSON.stringify(chat.parseMentions(body, members).filter((id) => id !== req.member.id)), sqlNow(), m.id]);
  const updated = await byId(m.id);
  await broadcast("chat.edited", updated);
  res.json(await shape(updated, req.member));
});

// The author or an admin removes a message; it stays as "(deleted)" so replies still make sense.
router.delete("/chat/messages/:id", requireSignedIn, async (req, res) => {
  const m = await byId(req.params.id);
  if (!m) return res.status(404).json({ error: "Message not found." });
  if (!chat.canDelete(m, req.member)) return res.status(403).json({ error: "You can only delete your own messages." });
  await adb.run("UPDATE chat_messages SET deletedAt = ? WHERE id = ?", [sqlNow(), m.id]);
  await adb.run("DELETE FROM chat_reactions WHERE messageId = ?", [m.id]);
  if (m.imageId) await adb.run("DELETE FROM chat_images WHERE id = ?", [m.imageId]);
  await broadcast("chat.deleted", await byId(m.id));
  res.status(204).end();
});

// Toggle one of the fixed reactions.
router.post("/chat/messages/:id/react", requireSignedIn, async (req, res) => {
  const m = await byId(req.params.id);
  if (!m || m.deletedAt) return res.status(404).json({ error: "Message not found." });
  const emoji = req.body?.emoji;
  if (!chat.REACTIONS.includes(emoji)) return res.status(400).json({ error: "Unknown reaction." });
  const had = await adb.one("SELECT 1 FROM chat_reactions WHERE messageId = ? AND memberId = ? AND emoji = ?", [m.id, req.member.id, emoji]);
  if (had) await adb.run("DELETE FROM chat_reactions WHERE messageId = ? AND memberId = ? AND emoji = ?", [m.id, req.member.id, emoji]);
  else await adb.run("INSERT INTO chat_reactions (messageId, memberId, emoji) VALUES (?, ?, ?)", [m.id, req.member.id, emoji]);
  await broadcast("chat.reaction", m);
  res.json(await shape(m, req.member));
});

// ---- Snapshot images ----

router.post("/chat/images", requireSignedIn, express.raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: chat.MAX_IMAGE_BYTES }), async (req, res) => {
  const buf = Buffer.isBuffer(req.body) ? req.body : null;
  const mime = chat.sniffImage(buf);
  if (!mime) return res.status(400).json({ error: "Upload a JPEG, PNG or WebP image." });
  const { id } = await adb.one("INSERT INTO chat_images (memberId, mime, data, bytes) VALUES (?, ?, ?, ?) RETURNING id", [req.member.id, mime, buf, buf.length]);
  res.status(201).json({ id, url: `/api/chat/images/${id}` });
});

// Members only, like the chat itself.
router.get("/chat/images/:id", requireSignedIn, async (req, res) => {
  const img = await adb.one("SELECT mime, data FROM chat_images WHERE id = ?", [intId(req.params.id)]);
  if (!img) return res.status(404).json({ error: "Image not found." });
  res.set({ "Content-Type": img.mime, "Cache-Control": "private, max-age=86400" });
  res.send(Buffer.from(img.data));
});

router.get("/chat/reactions", requireSignedIn, (req, res) => res.json(chat.REACTIONS));

module.exports = router;
