// Agents hub (WS11): the Home tab's data in one call, and the command palette's agent/run search.
//   GET /api/agents-hub/home     needs you, running now, my agents, followed agents, latest team feed
//   GET /api/agents-hub/search?q= agents, recent runs and Ask conversations matching q
const express = require("express");
const adb = require("../lib/db");
const { sqlNow } = require("../lib/db/time");
const { requireAi } = require("../middleware/auth");
const threads = require("../lib/agents/askThreads");

const router = express.Router();
const tryAll = async (sql, ...a) => { try { return await adb.many(sql, [...a]); } catch { return []; } };
const tryGet = async (sql, ...a) => { try { return await adb.one(sql, [...a]); } catch { return undefined; } };
const parse = (s, d = null) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

// An agent as the page needs it: identity, schedule triggers (not the whole spec), counts.
function agentView(a, runningIds) {
  const spec = parse(a.spec, {});
  return {
    id: a.id, slug: a.slug, name: a.name, description: a.description || "", icon: a.icon, kind: a.kind, status: a.status,
    visibility: a.visibility, ownerId: a.ownerId, ownerName: a.ownerName || null, lastRunAt: a.lastRunAt, nextRunAt: a.nextRunAt,
    triggers: Array.isArray(spec.triggers) ? spec.triggers.slice(0, 6) : [], running: runningIds.has(a.id), followers: a.followers || 0,
  };
}

const AGENT_COLS = `a.id, a.slug, a.name, a.description, a.icon, a.kind, a.status, a.visibility, a.ownerId, a.lastRunAt, a.nextRunAt, a.spec,
  m.name AS ownerName, (SELECT COUNT(*) FROM agent_follows f WHERE f.agentId = a.id) AS followers`;

function runView(r, agents) {
  const a = r.agentId ? agents.get(r.agentId) : null;
  return {
    id: r.id, workflow: r.workflow, symbol: r.symbol, status: r.status, costUsd: r.costUsd, createdAt: r.createdAt, summary: r.summary || null,
    memberId: r.memberId, memberName: r.memberName || null, trigger: r.trigger || null,
    agent: a ? { slug: a.slug, name: a.name, icon: a.icon, kind: a.kind } : null,
  };
}

router.get("/agents-hub/home", requireAi, async (req, res) => {
  const me = req.member.id;
  const running = await tryAll(`SELECT r.id, r.workflow, r.symbol, r.status, r.costUsd, r.createdAt, r.memberId, r.agentId, r."trigger" AS "trigger", m.name AS memberName
    FROM agent_runs r LEFT JOIN members m ON m.id = r.memberId
    WHERE r.status = 'running' AND r.createdAt >= ? AND (r.memberId IS NULL OR r.memberId = ? OR r.workflow NOT IN ('ask_pif','compare','what_if','meeting_prep','ideas','pitch_primer'))
    ORDER BY r.id DESC LIMIT 12`, sqlNow(Date.now() - 15 * 60e3), me);
  const runningIds = new Set(running.map((r) => r.agentId).filter(Boolean));
  const mine = await tryAll(`SELECT ${AGENT_COLS} FROM agents a LEFT JOIN members m ON m.id = a.ownerId WHERE a.ownerId = ? AND a.status != 'archived' ORDER BY a.updatedAt DESC NULLS LAST LIMIT 20`, me);
  const followed = await tryAll(`SELECT ${AGENT_COLS} FROM agent_follows f JOIN agents a ON a.id = f.agentId LEFT JOIN members m ON m.id = a.ownerId
    WHERE f.memberId = ? AND a.status != 'archived' AND (a.visibility = 'team' OR a.ownerId = ?) ORDER BY a.lastRunAt DESC NULLS LAST LIMIT 20`, me, me);
  const team = await tryAll(`SELECT ${AGENT_COLS} FROM agents a LEFT JOIN members m ON m.id = a.ownerId WHERE a.kind = 'custom' AND a.visibility = 'team' AND a.status = 'active' AND (a.ownerId IS NULL OR a.ownerId != ?)
    ORDER BY a.lastRunAt DESC NULLS LAST LIMIT 6`, me);
  const allAgents = new Map((await tryAll("SELECT id, slug, name, icon, kind FROM agents")).map((a) => [a.id, a]));
  const proposals = await tryAll("SELECT id, kind, symbol, title, runId, createdAt FROM agent_proposals WHERE status = 'pending' ORDER BY id DESC LIMIT 10");
  const pendingProposals = (await tryGet("SELECT COUNT(*) AS c FROM agent_proposals WHERE status = 'pending'"))?.c || 0;
  // Mentions and agent alerts the member hasn't read yet.
  const unread = await tryAll(`SELECT id, type, title, body, link, createdAt FROM notifications WHERE memberId = ? AND readAt IS NULL
    AND (type IN ('mention','agentBrief','tripwire') OR lower(type) LIKE 'agent%') ORDER BY id DESC LIMIT 8`, me);
  let feed = [];
  try {
    for (const f of await require("../lib/platform/feed").list({ limit: 8, memberId: me })) {
      const a = f.agentId ? allAgents.get(f.agentId) : null;
      const m = f.actorType === "member" && f.actorId ? await tryGet("SELECT name FROM members WHERE id = ?", f.actorId) : null;
      feed.push({ ...f, agent: a ? { slug: a.slug, name: a.name, icon: a.icon, kind: a.kind } : undefined, member: m ? { name: m.name } : undefined });
    }
  } catch { /* the feed isn't there yet */ }
  const recent = await tryAll(`SELECT r.id, r.workflow, r.symbol, r.status, r.costUsd, r.createdAt, r.summary, r.memberId, r.agentId, r."trigger" AS "trigger"
    FROM agent_runs r WHERE r.memberId = ? ORDER BY r.id DESC LIMIT 5`, me);
  res.json({
    needsYou: { proposals, pendingProposals, unread },
    running: running.map((r) => runView(r, allAgents)),
    myAgents: mine.map((a) => agentView(a, runningIds)),
    followed: followed.map((a) => agentView(a, runningIds)),
    teamAgents: team.map((a) => agentView(a, runningIds)),
    myRecentRuns: recent.map((r) => runView(r, allAgents)),
    feed,
    threads: await threads.listThreads(req.member, { limit: 4 }),
  });
});

router.get("/agents-hub/search", requireAi, async (req, res) => {
  const q = String(req.query.q || "").trim().slice(0, 60);
  const like = `%${q}%`;
  const me = req.member.id;
  const agents = await tryAll(`SELECT id, slug, name, description, icon, kind, status FROM agents
    WHERE status != 'archived' AND (visibility = 'team' OR ownerId = ?) AND (? = '' OR lower(name) LIKE lower(?) OR lower(slug) LIKE lower(?) OR lower(description) LIKE lower(?))
    ORDER BY CASE WHEN kind = 'builtin' THEN 1 ELSE 0 END, name LIMIT 8`, me, q, like, like, like);
  const allAgents = new Map((await tryAll("SELECT id, slug, name, icon, kind FROM agents")).map((a) => [a.id, a]));
  const runs = q ? await tryAll(`SELECT id, workflow, symbol, status, costUsd, createdAt, summary, memberId, agentId FROM agent_runs
    WHERE (memberId IS NULL OR memberId = ?) AND (lower(symbol) LIKE lower(?) OR lower(workflow) LIKE lower(?) OR lower(summary) LIKE lower(?) OR CAST(id AS TEXT) = ?)
    ORDER BY id DESC LIMIT 6`, me, like, like, like, q) : [];
  res.json({ agents, runs: runs.map((r) => runView(r, allAgents)), threads: q ? await threads.listThreads(req.member, { q, limit: 5 }) : [] });
});

// Mute (or unmute) the agent behind a notification: its run's agent stops notifying this member.
// Stored as an agent_follows row with notify 'none' (the engine skips those members).
router.post("/agents-hub/mute", requireAi, async (req, res) => {
  const runId = Number(req.body?.runId), on = req.body?.mute !== false;
  const run = Number.isInteger(runId) ? await tryGet("SELECT agentId FROM agent_runs WHERE id = ?", runId) : null;
  const agent = run?.agentId ? await tryGet("SELECT id, name, slug FROM agents WHERE id = ?", run.agentId) : null;
  if (!agent) return res.status(404).json({ error: "That notification isn't from an agent." });
  await adb.run(`INSERT INTO agent_follows (agentId, memberId, notify) VALUES (?, ?, ?)
    ON CONFLICT(agentId, memberId) DO UPDATE SET notify = excluded.notify`, [agent.id, req.member.id, on ? "none" : "inbox"]);
  res.json({ agent: { id: agent.id, name: agent.name, slug: agent.slug }, muted: on });
});

module.exports = router;
module.exports.autoMount = true;
