// Following agents (WS7). A member follows an agent to hear about what it posts, at one of
// four levels (stored in agent_follows.notify):
//   all     every feed post by the agent goes to the inbox
//   inbox   (default) high-importance posts go to the inbox; the rest wait for the evening digest
//   digest  everything waits for the evening digest
//   off     nothing (the agent still shows under "Followed" on the feed)
// Will's rule still holds: don't overload alerts. A burst from one agent in one pass is folded
// into one notification, and the digest is one notification a weekday, only when there's news.
const adb = require("../db");
const { sqlNow } = require("../db/time");
const { ensure } = require("./store");
const query = require("./query");

const LEVELS = ["all", "inbox", "digest", "off"];
const LEVEL_ALIASES = { push: "all", none: "off" }; // WS2's /api/platform/agents/:id/follow uses push/none
const DIGEST_HOUR_UTC = 22; // same time as the research digest (lib/agents/digest.js)
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status, expose: true });

const normLevel = (l) => {
  const v = LEVEL_ALIASES[l] || l || "inbox";
  if (!LEVELS.includes(v)) throw bad(`Notify level must be one of ${LEVELS.join(", ")}.`);
  return v;
};

// An agent the member may see (team, own, or admin), by id or slug.
async function visibleAgent(member, idOrSlug) {
  const byId = /^\d+$/.test(String(idOrSlug));
  const a = await adb.one(`SELECT * FROM agents WHERE ${byId ? "id" : "slug"} = ?`, [byId ? Number(idOrSlug) : String(idOrSlug)]);
  if (!a) return null;
  if (a.visibility === "private" && a.ownerId !== member.id && !member.isAdmin) return null;
  return a;
}

async function follow(member, agentId, level = "inbox") {
  await ensure();
  const n = normLevel(level);
  await adb.run(`INSERT INTO agent_follows (agentId, memberId, notify) VALUES (?, ?, ?)
    ON CONFLICT(agentId, memberId) DO UPDATE SET notify = excluded.notify`, [agentId, member.id, n === "off" ? "none" : n]); // WS2's engine skips 'none'

  return await status(member, agentId);
}

async function unfollow(member, agentId) {
  await ensure();
  await adb.run("DELETE FROM agent_follows WHERE agentId = ? AND memberId = ?", [agentId, member.id]);
  return await status(member, agentId);
}

async function status(member, agentId) {
  const mine = await adb.one("SELECT notify FROM agent_follows WHERE agentId = ? AND memberId = ?", [agentId, member.id]);
  const count = (await adb.one("SELECT COUNT(*) AS c FROM agent_follows WHERE agentId = ?", [agentId])).c;
  return { following: !!mine, notify: mine ? LEVEL_ALIASES[mine.notify] || mine.notify : null, followers: count };
}

async function followers(agentId) {
  return await adb.many(`SELECT f.memberId AS id, m.name, f.notify, f.createdAt FROM agent_follows f JOIN members m ON m.id = f.memberId
    WHERE f.agentId = ? AND m.active = 1 ORDER BY f.createdAt`, [agentId]);
}

async function followedBy(memberId) {
  return await adb.many("SELECT agentId, notify FROM agent_follows WHERE memberId = ?", [memberId]);
}

// ---- Background: notifications for followed agents ----

async function cursor(name) {
  return (await adb.one("SELECT lastId FROM feed_cursors WHERE name = ?", [name]))?.lastId ?? null;
}
async function setCursor(name, id) {
  await adb.run(`INSERT INTO feed_cursors (name, lastId) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET lastId = excluded.lastId, updatedAt = ?`, [name, id, sqlNow()]);
}

const activeMember = (id) => adb.one("SELECT id, name, isAdmin, canUseAi FROM members WHERE id = ? AND active = 1 AND passwordHash IS NOT NULL", [id]);

// Who may read a raw feed row (privacy rules from query.js), for one member.
async function canSee(row, m) {
  const aud = await query.audience(row);
  return aud === null || aud.includes(m.id) || !!m.isAdmin;
}

// Sends inbox notifications for agent posts since the last pass. Returns the number sent.
// First call on a database only sets the watermark (no flood of old items).
async function notifyNew({ notify = require("../notify").notify } = {}) {
  if (!(await ensure())) return 0;
  const max = (await adb.one("SELECT MAX(id) AS m FROM feed_items")).m || 0;
  const from = await cursor("follow_notify");
  if (from === null) { await setCursor("follow_notify", max); return 0; }
  if (max <= from) return 0;
  const rows = await adb.many(`SELECT f.*, a.slug AS agentSlug, a.name AS agentName, a.ownerId AS agentOwnerId, a.visibility AS agentVisibility
    FROM feed_items f JOIN agents a ON a.id = f.agentId WHERE f.id > ? AND f.id <= ? ORDER BY f.id`, [from, max]);
  // memberId -> agentId -> [rows]
  const per = new Map();
  for (const r of rows) {
    for (const fl of await adb.many("SELECT memberId, notify FROM agent_follows WHERE agentId = ?", [r.agentId])) {
      const lvl = LEVEL_ALIASES[fl.notify] || fl.notify || "inbox";
      if (lvl === "off" || lvl === "digest") continue;
      if (lvl === "inbox" && r.importance !== "high") continue;
      if (r.actorType === "member" && r.actorId === fl.memberId) continue;
      if (r.triggeredBy && r.triggeredBy === fl.memberId) continue;
      const m = await activeMember(fl.memberId);
      if (!m || !(await canSee(r, m))) continue;
      if (!per.has(m.id)) per.set(m.id, new Map());
      const byAgent = per.get(m.id);
      if (!byAgent.has(r.agentId)) byAgent.set(r.agentId, []);
      byAgent.get(r.agentId).push(r);
    }
  }
  let sent = 0;
  for (const [memberId, byAgent] of per) {
    for (const [, list] of byAgent) {
      const first = list[list.length - 1];
      const title = list.length === 1
        ? `${first.agentName}: ${first.title || "new post"}`
        : `${first.agentName} posted ${list.length} times`;
      const body = list.slice(-4).map((r) => `• ${r.symbol ? `${r.symbol}: ` : ""}${r.title || r.kind}`).join("\n");
      try {
        sent += (await notify([memberId], { type: "agentFollowed", title, body, link: list.length === 1 ? `#/feed/item/${first.id}` : `#/agents/a/${encodeURIComponent(first.agentSlug)}` })).length;
      } catch (err) { console.error("[feed] follow notify failed:", err.message); }
    }
  }
  await setCursor("follow_notify", max);
  return sent;
}

const sqlTime = (d) => d.toISOString().replace("T", " ").slice(0, 19);

// Evening digest for followed agents: everything from followed agents at level inbox (normal
// and low importance) or digest since the last one, one notification per member with news.
async function digestLines(memberId, sinceId) {
  const m = await activeMember(memberId);
  if (!m) return [];
  const rows = await adb.many(`SELECT f.*, a.name AS agentName, a.ownerId AS agentOwnerId, a.visibility AS agentVisibility, fl.notify
    FROM feed_items f JOIN agents a ON a.id = f.agentId JOIN agent_follows fl ON fl.agentId = f.agentId AND fl.memberId = ?
    WHERE f.id > ? ORDER BY f.id`, [memberId, sinceId]);
  const out = [];
  for (const r of rows) {
    if ((r.notify === "digest" || ((r.notify || "inbox") === "inbox" && r.importance !== "high")) && (await canSee(r, m))) out.push(r);
  }
  return out.map((r) => `${r.agentName}: ${r.symbol ? `${r.symbol} ` : ""}${r.title || r.kind}`.replace(/\s+/g, " ").trim());
}

async function maybeSendDigest({ now = new Date(), notify = require("../notify").notify } = {}) {
  if (!(await ensure())) return null;
  const dow = now.getUTCDay();
  if (dow === 0 || dow === 6 || now.getUTCHours() < DIGEST_HOUR_UTC) return null;
  const day = now.toISOString().slice(0, 10);
  const marker = `follow_digest:${day}`;
  if ((await cursor(marker)) !== null) return null;
  const since = (await cursor("follow_digest")) ?? ((await adb.one("SELECT MAX(id) AS m FROM feed_items WHERE createdAt < ?", [sqlTime(new Date(now.getTime() - 864e5))])).m || 0);
  const max = (await adb.one("SELECT MAX(id) AS m FROM feed_items")).m || 0;
  let sent = 0;
  for (const { memberId } of await adb.many("SELECT DISTINCT memberId FROM agent_follows")) {
    const lines = await digestLines(memberId, since);
    if (!lines.length) continue;
    let body = "", shown = 0;
    for (const l of lines) { const next = `${body}${body ? "\n" : ""}• ${l}`; if (next.length > 460) break; body = next; shown++; }
    if (shown < lines.length) body += `\n+ ${lines.length - shown} more`;
    try { sent += (await notify([memberId], { type: "agentFollowed", title: `Agents you follow: ${lines.length} new post${lines.length === 1 ? "" : "s"}`, body, link: "#/feed/followed" })).length; }
    catch (err) { console.error("[feed] follow digest failed:", err.message); }
  }
  await setCursor("follow_digest", max);
  await setCursor(marker, max);
  return { sent };
}

module.exports = { LEVELS, normLevel, visibleAgent, follow, unfollow, status, followers, followedBy, notifyNew, maybeSendDigest, digestLines };
