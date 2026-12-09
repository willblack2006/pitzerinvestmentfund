// Ask PIF conversations (WS11): threads, turns, @agent addressing, sharing with the team.
// Each turn is one ask_pif run, started in the background so the page can stream it
// (lib/agents/stream.js). Tables: lib/schema/ask.js. The agents and feed tables come from the
// platform foundation (WS1); every use of them is guarded so this works before they exist.
const adb = require("../db");
const { sqlNow } = require("../db/time");
const runs = require("./runs");
const stream = require("./stream");
const { ask } = require("./workflows/ask");

const tryGet = async (sql, ...a) => { try { return await adb.one(sql, [...a]); } catch { return undefined; } };
const tryAll = async (sql, ...a) => { try { return await adb.many(sql, [...a]); } catch { return []; } };
const tryRun = async (sql, ...a) => { try { return await adb.run(sql, [...a]); } catch { return null; } };
const parse = (s, d = null) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
// "@earnings-watch what changed?" -> { slug: "earnings-watch", rest: "what changed?" }
function parseMention(question) {
  const m = /^\s*@([a-z0-9][a-z0-9-]{0,62})\b[\s,:]*/i.exec(String(question || ""));
  return m ? { slug: m[1].toLowerCase(), rest: String(question).slice(m[0].length).trim() } : null;
}

// Team agents a member can address: team-visible ones and their own private ones, not archived.
async function addressableAgents(member) {
  const rows = await tryAll(`SELECT id, slug, name, description, icon, kind, workflow, ownerId, visibility, status, spec FROM agents
    WHERE status != 'archived' AND (visibility = 'team' OR ownerId = ?) ORDER BY kind = 'builtin', name`, member.id);
  return rows.map((a) => ({ id: a.id, slug: a.slug, name: a.name, description: a.description || "", icon: a.icon || "bot", kind: a.kind, status: a.status, mine: a.ownerId === member.id }));
}

// The persona Ask PIF answers as when a member writes @slug. null when there is no such agent
// (or the agents table doesn't exist yet).
async function personaFor(slug, member) {
  if (!slug || !SLUG.test(slug)) return null;
  const a = await tryGet("SELECT id, slug, name, description, ownerId, visibility, status, spec FROM agents WHERE slug = ?", slug);
  if (!a || a.status === "archived" || (a.visibility === "private" && a.ownerId !== member.id && !member.isAdmin)) return null;
  const spec = parse(a.spec, {});
  const instructions = (spec.steps || []).filter((s) => s.type === "ai" && s.instructions).map((s) => s.instructions).join("\n\n") || a.description || "";
  const symbols = spec.scope?.universe === "symbols" ? (spec.scope.symbols || []) : [];
  return { id: a.id, slug: a.slug, name: a.name, description: a.description || "", instructions, symbols };
}

const canSee = (t, member) => !!t && !t.archivedAt && (t.memberId === member.id || t.visibility === "team" || member.isAdmin);

async function threadRow(id) { return await adb.one("SELECT * FROM ask_threads WHERE id = ?", [Number(id)]); }

async function feedbackFor(runIds, memberId) {
  if (!runIds.length) return {};
  const rows = await tryAll(`SELECT runId, verdict, memberId FROM agent_feedback WHERE runId IN (${runIds.map(() => "?").join(",")})`, ...runIds);
  const out = {};
  for (const r of rows) {
    const f = (out[r.runId] ||= { useful: 0, wrong: 0, not_useful: 0, mine: null });
    f[r.verdict]++;
    if (r.memberId === memberId) f.mine = r.verdict;
  }
  return out;
}

async function threadView(t, member, { withTurns = false } = {}) {
  const owner = t.memberId ? await adb.one("SELECT id, name FROM members WHERE id = ?", [t.memberId]) : null;
  const count = Number((await adb.one("SELECT COUNT(*) AS c FROM ask_messages WHERE threadId = ?", [t.id])).c);
  const base = {
    id: t.id, title: t.title, agentSlug: t.agentSlug, visibility: t.visibility, sharedAt: t.sharedAt, forkedFrom: t.forkedFrom,
    createdAt: t.createdAt, updatedAt: t.updatedAt, turns: count, mine: t.memberId === member.id, owner: owner ? { id: owner.id, name: owner.name } : null,
  };
  if (!withTurns) return base;
  const msgs = await adb.many(`SELECT m.id, m.question, m.agentSlug, m.runId, m.createdAt, m.memberId, r.status, r.output, r.error, r.costUsd
    FROM ask_messages m LEFT JOIN agent_runs r ON r.id = m.runId WHERE m.threadId = ? ORDER BY m.id`, [t.id]);
  const fb = await feedbackFor(msgs.map((m) => m.runId).filter(Boolean), member.id);
  // Newest proposal each answer's run filed (approval state shown under the answer).
  const props = await tryAll(`SELECT runId, status, title FROM agent_proposals WHERE runId IN (${msgs.map(() => "?").join(",") || "NULL"}) ORDER BY id`, ...msgs.map((m) => m.runId));
  const approvalOf = {}; for (const p of props) approvalOf[p.runId] = { status: p.status, title: p.title };
  return { ...base, messages: msgs.map((m) => ({
    id: m.id, question: m.question, agentSlug: m.agentSlug, runId: m.runId, createdAt: m.createdAt,
    status: m.status || "failed", error: m.error, costUsd: m.costUsd, output: parse(m.output), approval: approvalOf[m.runId] || null,
    feedback: fb[m.runId] || { useful: 0, wrong: 0, not_useful: 0, mine: null },
  })) };
}

async function listThreads(member, { scope = "mine", limit = 30, q = "", offset = 0 } = {}) {
  const like = q ? `%${String(q).slice(0, 80)}%` : null;
  const where = scope === "team" ? "visibility = 'team'" : "memberId = @me";
  const rows = await adb.many(`SELECT * FROM ask_threads WHERE archivedAt IS NULL AND ${where} ${like ? "AND lower(title) LIKE lower(@like)" : ""} ORDER BY updatedAt DESC, id DESC LIMIT @limit OFFSET @offset`, { me: member.id, limit: Math.min(100, Math.max(1, Number(limit) || 30)), offset: Math.max(0, Number(offset) || 0), ...(like ? { like } : {}) });
  const out = [];
  for (const t of rows) out.push(await threadView(t, member));
  return out;
}

// Earlier turns (question + answer text) for a follow-up.
async function historyOf(threadId) {
  return (await adb.many(`SELECT m.question, r.output FROM ask_messages m LEFT JOIN agent_runs r ON r.id = m.runId WHERE m.threadId = ? ORDER BY m.id DESC LIMIT 3`, [threadId])).reverse().map((m) => ({ question: m.question, answer: parse(m.output)?.answer || "" }));
}

// Starts one Ask turn in the background. Resolves with the run id as soon as the run exists;
// the answer arrives on the run's stream (and in agent_runs).
// The page the member is on ("Using: AAPL Valuation" pill), as a note ahead of the earlier turns. Removing the pill sends none.
function cleanContext(c) {
  if (!c || typeof c !== "object") return null;
  const symbol = /^[A-Za-z0-9.\-]{1,12}$/.test(String(c.symbol || "")) ? String(c.symbol).toUpperCase() : null;
  const page = String(c.page || "").replace(/\s+/g, " ").trim().slice(0, 80);
  return symbol || page ? { symbol, page } : null;
}
const withContext = (history, ctx) => (ctx ? [...history, { question: "Which page am I on?", answer: `The member is looking at ${[ctx.symbol, ctx.page].filter(Boolean).join(" ")}. Use it to resolve "this" or "it".` }] : history);

function startTurn({ member, question, persona, history, context = null }) {
  history = withContext(history, cleanContext(context));
  return new Promise((resolve, reject) => {
    let id = null;
    const addressed = persona?.id ? { agentId: persona.id, trigger: "mention", triggeredBy: member.id } : {};
    runs.run({ workflow: "ask_pif", memberId: member.id, ...addressed, onCreate: (runId) => { id = runId; stream.expect(runId); resolve(runId); } },
      (ctx) => ask({ question, history, persona }, ctx))
      .catch((err) => { if (id == null) reject(err); /* else: recorded on the run and sent on its stream */ });
  });
}

const titleOf = (q) => { const t = String(q).replace(/\s+/g, " ").trim(); return t.length > 80 ? `${t.slice(0, 77)}…` : t; };

// Validates the question and the @agent. Returns { question, persona, slug } or throws a 400.
async function prepare(member, rawQuestion, agentSlug) {
  let question = String(rawQuestion || "").trim().slice(0, 1000);
  let slug = agentSlug ? String(agentSlug).toLowerCase() : null;
  const m = parseMention(question);
  if (m) { slug = m.slug; question = m.rest; }
  // "@compare NVDA AMD" is not a team agent: it asks the compare question (the desk's Compare folded into Ask).
  if (slug === "compare") {
    const syms = [...new Set((question.match(/[A-Za-z][A-Za-z0-9.\-]{0,11}/g) || []).map((x) => x.toUpperCase()))];
    if (syms.length < 2 || syms.length > 4) throw Object.assign(new Error("Name two to four tickers to compare, like @compare NVDA AMD."), { status: 400 });
    question = `Compare ${syms.slice(0, -1).join(", ")} and ${syms[syms.length - 1]}: valuation, growth, risks and how each fits our portfolio.`;
    slug = null;
  }
  if (question.length < 3) throw Object.assign(new Error("Ask a question."), { status: 400 });
  let persona = null;
  if (slug) {
    persona = await personaFor(slug, member);
    if (!persona) throw Object.assign(new Error(`There is no team agent called @${slug}.`), { status: 400, code: "no_such_agent" });
  }
  return { question, persona, slug: persona?.slug || null };
}

async function createThread(member, { question, agentSlug = null, forkOf = null, context = null } = {}) {
  const p = await prepare(member, question, agentSlug);
  let history = [];
  if (forkOf) {
    const src = await threadRow(forkOf);
    if (!canSee(src, member)) throw Object.assign(new Error("No such conversation."), { status: 404 });
    history = await historyOf(src.id);
  }
  const runId = await startTurn({ member, question: p.question, persona: p.persona, history, context });
  const tid = Number((await adb.one("INSERT INTO ask_threads (memberId, title, agentSlug, forkedFrom) VALUES (?, ?, ?, ?) RETURNING id", [member.id, titleOf(p.question), p.slug, forkOf ? Number(forkOf) : null])).id);
  // A continued conversation keeps the earlier turns visible as the start of the new thread.
  if (forkOf) await adb.run("INSERT INTO ask_messages (threadId, memberId, question, agentSlug, runId, createdAt) SELECT CAST(? AS INTEGER), memberId, question, agentSlug, runId, createdAt FROM ask_messages WHERE threadId = ? ORDER BY id", [tid, Number(forkOf)]);
  const mid = Number((await adb.one("INSERT INTO ask_messages (threadId, memberId, question, agentSlug, runId) VALUES (?, ?, ?, ?, ?) RETURNING id", [tid, member.id, p.question, p.slug, runId])).id);
  return { thread: await threadView(await threadRow(tid), member), runId, messageId: mid };
}

async function addTurn(member, threadId, { question, agentSlug = null, context = null } = {}) {
  const t = await threadRow(threadId);
  if (!canSee(t, member)) throw Object.assign(new Error("No such conversation."), { status: 404 });
  if (t.memberId !== member.id) throw Object.assign(new Error("This is a teammate's conversation. Continue it as your own instead."), { status: 403, code: "not_owner" });
  const p = await prepare(member, question, agentSlug || t.agentSlug);
  const runId = await startTurn({ member, question: p.question, persona: p.persona, history: await historyOf(t.id), context });
  const mid = Number((await adb.one("INSERT INTO ask_messages (threadId, memberId, question, agentSlug, runId) VALUES (?, ?, ?, ?, ?) RETURNING id", [t.id, member.id, p.question, p.slug, runId])).id);
  await adb.run("UPDATE ask_threads SET updatedAt = ? WHERE id = ?", [sqlNow(), t.id]);
  return { thread: await threadView(await threadRow(t.id), member), runId, messageId: mid };
}

// Share with the team (or take back). Posts one feed item the first time (WS1/WS7 feed), and
// marks the runs shared so teammates can open them.
async function share(member, threadId, on = true) {
  const t = await threadRow(threadId);
  if (!canSee(t, member) || (t.memberId !== member.id && !member.isAdmin)) throw Object.assign(new Error("No such conversation."), { status: 404 });
  const runIds = (await adb.many("SELECT runId FROM ask_messages WHERE threadId = ? AND runId IS NOT NULL", [t.id])).map((r) => r.runId);
  if (on) await adb.run("UPDATE ask_threads SET visibility = 'team', sharedAt = COALESCE(sharedAt, ?), updatedAt = updatedAt WHERE id = ?", [sqlNow(), t.id]);
  else await adb.run("UPDATE ask_threads SET visibility = 'private', updatedAt = updatedAt WHERE id = ?", [t.id]);
  for (const id of runIds) await tryRun("UPDATE agent_runs SET shared = ? WHERE id = ?", on ? 1 : 0, id);
  let feedItemId = t.feedItemId;
  if (on && !feedItemId) {
    try {
      const feed = require("../platform/feed");
      const last = await adb.one("SELECT m.runId, r.output FROM ask_messages m LEFT JOIN agent_runs r ON r.id = m.runId WHERE m.threadId = ? ORDER BY m.id DESC LIMIT 1", [t.id]);
      const out = parse(last?.output, {});
      feedItemId = await feed.post({
        kind: "ask_shared", actorType: "member", actorId: member.id, runId: last?.runId || null, symbol: null,
        title: t.title, body: { threadId: t.id, answer: String(out.answer || "").slice(0, 600), turns: runIds.length, agentSlug: t.agentSlug, link: `#/agents/ask?thread=${t.id}` },
        importance: "normal",
      });
      if (feedItemId) await adb.run("UPDATE ask_threads SET feedItemId = ? WHERE id = ?", [feedItemId, t.id]);
    } catch { /* the feed isn't there yet: the thread is still shared in the Ask tab */ }
  }
  return await threadView(await threadRow(t.id), member);
}

async function rename(member, threadId, title) {
  const t = await threadRow(threadId);
  if (!t || t.memberId !== member.id || t.archivedAt) throw Object.assign(new Error("No such conversation."), { status: 404 });
  const clean = String(title || "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!clean) throw Object.assign(new Error("A title is required."), { status: 400 });
  await adb.run("UPDATE ask_threads SET title = ? WHERE id = ?", [clean, t.id]);
  return await threadView(await threadRow(t.id), member);
}

async function archive(member, threadId) {
  const t = await threadRow(threadId);
  if (!t || (t.memberId !== member.id && !member.isAdmin) || t.archivedAt) throw Object.assign(new Error("No such conversation."), { status: 404 });
  await adb.run("UPDATE ask_threads SET archivedAt = ? WHERE id = ?", [sqlNow(), t.id]);
}

// Can this member watch run `id`? Their own, any agent run, or a turn of a thread shared with the team.
async function canWatchRun(member, run) {
  if (!run) return false;
  if (!run.memberId || run.memberId === member.id || member.isAdmin) return true;
  if (run.shared) return true;
  return !!(await tryGet("SELECT 1 AS ok FROM ask_messages m JOIN ask_threads t ON t.id = m.threadId WHERE m.runId = ? AND t.visibility = 'team' AND t.archivedAt IS NULL", run.id));
}

module.exports = { parseMention, addressableAgents, personaFor, listThreads, threadView, threadRow, canSee, createThread, addTurn, share, rename, archive, canWatchRun, historyOf };
