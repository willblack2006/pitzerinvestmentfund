// Agents API: spending, the event feed, runs with their steps and cost, briefs, member feedback,
// the approval queue, and on-demand runs. Members with AI access only (admins always have it).
const express = require("express");
const aiOff = require("../lib/agents/aiOff");
const adb = require("../lib/db");
const { sqlNow } = require("../lib/db/time");
const { requireAi } = require("../middleware/auth");
const budget = require("../lib/agents/budget");
const agents = require("../lib/agents");
const runs = require("../lib/agents/runs");
const router_ = require("../lib/agents/router");
const proposals = require("../lib/agents/proposals");
const sec = require("../lib/sources/sec");
const openai = require("../lib/sources/openai");

const router = express.Router();
const BRIEF_WORKFLOWS = ["filing_flash", "earnings_flash", "earnings_preview", "weekly_memo", "macro_brief", "ownership_watch", "policy_watch", "data_qa"];

const runSummary = (r) => ({
  id: r.id, workflow: r.workflow, eventId: r.eventId, memberId: r.memberId, symbol: r.symbol, status: r.status,
  model: r.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd,
  error: require("../lib/llm/quota").safeText(r.error), createdAt: r.createdAt, finishedAt: r.finishedAt,
});

async function feedbackFor(runIds, memberId) {
  if (!runIds.length) return {};
  const q = runIds.map(() => "?").join(",");
  const rows = await adb.many(`SELECT runId, verdict, memberId FROM agent_feedback WHERE runId IN (${q})`, [...runIds]);
  const out = {};
  for (const r of rows) {
    const f = (out[r.runId] ||= { useful: 0, wrong: 0, not_useful: 0, mine: null });
    f[r.verdict]++;
    if (r.memberId === memberId) f.mine = r.verdict;
  }
  return out;
}

router.get("/agents/overview", requireAi, async (req, res) => {
  const events = await adb.many("SELECT id, symbol, type, items, title, sourceUrl, asOf, tier, workflow, status, createdAt FROM agent_events ORDER BY id DESC LIMIT 50");
  // Agent runs show to everyone with AI access; a member's own questions show only to them.
  const recent = await adb.many("SELECT * FROM agent_runs WHERE memberId IS NULL OR memberId = ? ORDER BY id DESC LIMIT 50", [req.member.id]);
  const since = await budget.monthStart();
  const byFeature = await adb.many("SELECT workflow, COUNT(*) AS runs, ROUND(CAST(SUM(costUsd) AS numeric), 4) AS costUsd FROM agent_runs WHERE createdAt >= ? GROUP BY workflow ORDER BY SUM(costUsd) DESC", [since]);
  const acceptance = await adb.many(`SELECT r.workflow, SUM(CASE WHEN f.verdict = 'useful' THEN 1 ELSE 0 END) AS useful, SUM(CASE WHEN f.verdict = 'wrong' THEN 1 ELSE 0 END) AS wrong, SUM(CASE WHEN f.verdict = 'not_useful' THEN 1 ELSE 0 END) AS notUseful
    FROM agent_feedback f JOIN agent_runs r ON r.id = f.runId GROUP BY r.workflow`);
  res.json({
    aiConfigured: aiOff.aiOn(),
    budget: await budget.status(req.member.id),
    workflows: await agents.registered(),
    monthByFeature: byFeature,
    acceptance,
    pendingProposals: (await adb.one("SELECT COUNT(*) AS c FROM agent_proposals WHERE status = 'pending'")).c,
    events,
    runs: recent.map(runSummary),
  });
});

// Stop a run that is working. The owner or an admin; the run ends as "cancelled" with the cost so far kept.
router.post("/agents/runs/:id/cancel", requireAi, async (req, res) => {
  const row = await adb.one("SELECT id, memberId, status, error FROM agent_runs WHERE id = ?", [Number(req.params.id)]);
  if (!row || (row.memberId !== req.member.id && !req.member.isAdmin)) return res.status(404).json({ error: "No such run." });
  if (row.status !== "running") return res.json({ runId: row.id, status: runs.runStatusOf(row) });
  const status = await runs.cancelRun(row.id);
  res.json({ runId: row.id, status });
});

// The answer of a run as Markdown with its sources ("Export as Markdown"; ?download=1 sends it as a file).
router.get("/agents/runs/:id/export.md", requireAi, async (req, res) => {
  const r = await runs.getRun(Number(req.params.id));
  if (!r || (r.memberId && r.memberId !== req.member.id && !req.member.isAdmin && !(await require("../lib/feed/share").isShared(r)))) return res.status(404).json({ error: "No such run." });
  if (!r.output) return res.status(409).json({ error: "This run has no answer to export." });
  res.type("text/markdown; charset=utf-8");
  if (req.query.download) res.set("Content-Disposition", `attachment; filename="pif-${r.workflow}-${r.id}.md"`);
  res.send(require("../lib/agents/exportMd").answerMarkdown(r.output, { runId: r.id, createdAt: r.createdAt, costUsd: r.costUsd }));
});

router.get("/agents/runs/:id", requireAi, async (req, res) => {
  const r = await runs.getRun(Number(req.params.id));
  if (!r || (r.memberId && r.memberId !== req.member.id && !req.member.isAdmin && !(await require("../lib/feed/share").isShared(r)))) return res.status(404).json({ error: "No such run." });
  const event = r.eventId ? await adb.one("SELECT * FROM agent_events WHERE id = ?", [r.eventId]) : null;
  res.json({ ...r, event, feedback: (await feedbackFor([r.id], req.member.id))[r.id] || { useful: 0, wrong: 0, not_useful: 0, mine: null } });
});

// The member's own run that is working right now (newest, started in the last 10 minutes), with
// its steps so far. The page polls this while it waits on a POST so it can show what the agent
// is doing instead of a static "loading" line. ?workflow= narrows it; ?symbol= too.
router.get("/agents/runs-live", requireAi, async (req, res) => {
  const workflow = req.query.workflow ? String(req.query.workflow).slice(0, 40) : null;
  const symbol = req.query.symbol ? String(req.query.symbol).toUpperCase().slice(0, 12) : null;
  const since = new Date(Date.now() - 10 * 60e3).toISOString().replace("T", " ").slice(0, 19);
  const r = await adb.one(`SELECT id, workflow, symbol, status, steps, costUsd, createdAt FROM agent_runs
    WHERE memberId = ? AND status = 'running' AND createdAt >= ? ${workflow ? "AND workflow = ?" : ""} ${symbol ? "AND symbol = ?" : ""} ORDER BY id DESC LIMIT 1`, [req.member.id, since, ...(workflow ? [workflow] : []), ...(symbol ? [symbol] : [])]);
  if (!r) return res.json({ run: null });
  const steps = JSON.parse(r.steps || "[]").map((s) => ({ at: s.at, kind: s.kind, name: s.name, args: s.args, ok: s.ok, toolCalls: s.toolCalls }));
  res.json({ run: { id: r.id, workflow: r.workflow, symbol: r.symbol, status: r.status, costUsd: r.costUsd, createdAt: r.createdAt, steps } });
});

// Briefs (filing and earnings flashes), newest first; ?symbol= for one holding.
router.get("/agents/briefs", requireAi, async (req, res) => {
  // The nightly data check is housekeeping for admins; members never see it on Today or in the briefs list.
  const workflows = req.member.isAdmin ? BRIEF_WORKFLOWS : BRIEF_WORKFLOWS.filter((w) => w !== "data_qa");
  const symbol = req.query.symbol ? String(req.query.symbol).toUpperCase().slice(0, 12) : null;
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
  const rows = await adb.many(`SELECT id, workflow, symbol, output, costUsd, createdAt FROM agent_runs
    WHERE status = 'done' AND workflow IN (${workflows.map(() => "?").join(",")}) ${symbol ? "AND symbol = ?" : ""} ORDER BY id DESC LIMIT ?`, [...workflows, ...(symbol ? [symbol] : []), limit]);
  const fb = await feedbackFor(rows.map((r) => r.id), req.member.id);
  res.json({ briefs: rows.map((r) => ({ runId: r.id, workflow: r.workflow, symbol: r.symbol, costUsd: r.costUsd, createdAt: r.createdAt, brief: JSON.parse(r.output || "null"), feedback: fb[r.id] || { useful: 0, wrong: 0, not_useful: 0, mine: null } })) });
});

router.post("/agents/runs/:id/feedback", requireAi, async (req, res) => {
  const id = Number(req.params.id);
  const { verdict, note = "" } = req.body || {};
  if (!["useful", "wrong", "not_useful"].includes(verdict)) return res.status(400).json({ error: "verdict must be useful, wrong or not_useful." });
  const r = await adb.one("SELECT * FROM agent_runs WHERE id = ?", [id]);
  if (!r || (r.memberId && r.memberId !== req.member.id && !(await require("../lib/feed/share").isShared(r)))) return res.status(404).json({ error: "No such run." });
  await adb.run(`INSERT INTO agent_feedback (runId, memberId, verdict, note, createdAt) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(runId, memberId) DO UPDATE SET verdict = excluded.verdict, note = excluded.note, createdAt = excluded.createdAt`, [id, req.member.id, verdict, String(note).slice(0, 1000), sqlNow()]);
  res.json((await feedbackFor([id], req.member.id))[id]);
});

// Brief one filing now (any ticker), on the member's own daily budget.
router.post("/agents/brief", requireAi, async (req, res) => {
  if (aiOff.guard(res)) return;
  const symbol = String(req.body?.symbol || "").toUpperCase().trim();
  const accession = String(req.body?.accession || "").trim();
  if (!/^[A-Z0-9.\-]{1,12}$/.test(symbol) || !accession) return res.status(400).json({ error: "symbol and accession are required." });
  let f;
  try { f = (await sec.getAllRecentFilings(symbol)).find((x) => x.accession === accession); }
  catch (err) { return res.status(502).json({ error: `SEC EDGAR couldn't be read: ${err.message}` }); }
  if (!f) return res.status(404).json({ error: "Filing not found for that ticker." });
  await agents.recordEvent({ dedupeKey: `filing:${f.accession}`, symbol, type: f.form, items: f.items || "", title: `${symbol} ${f.form} filed ${f.filingDate}`, sourceUrl: f.url, asOf: f.filingDate, payload: f });
  const e = await adb.one("SELECT * FROM agent_events WHERE dedupeKey = ?", [`filing:${f.accession}`]);
  const r = router_.classify(e);
  const workflow = r.workflow === "earnings_flash" ? "earnings_flash" : "filing_flash";
  if (!agents.workflows[workflow]) return res.status(501).json({ error: "That workflow isn't available." });
  try {
    const out = await runs.run({ workflow, eventId: e.id, memberId: req.member.id, symbol }, (ctx) => agents.workflows[workflow]({ ...e, tier: "digest", workflow, payload: f }, ctx));
    await adb.run("UPDATE agent_events SET status = 'done', tier = ?, workflow = ? WHERE id = ?", [r.tier, workflow, e.id]);
    res.json({ runId: out.runId, brief: out.output, costUsd: out.costUsd });
  } catch (err) {
    res.status(err.status || 502).json({ error: err.message, runId: err.runId || null, code: err.code });
  }
});

// Approval queue.
router.get("/agents/proposals", requireAi, async (req, res) => {
  const status = ["pending", "approved", "rejected"].includes(req.query.status) ? req.query.status : "pending";
  res.json({ proposals: await proposals.list({ status }) });
});

router.post("/agents/proposals/:id/decide", requireAi, async (req, res) => {
  const approve = req.body?.approve === true;
  if (req.body?.approve !== true && req.body?.approve !== false) return res.status(400).json({ error: "approve must be true or false." });
  res.json(await proposals.decide(Number(req.params.id), req.member, approve));
});

module.exports = router;

// ---- Ask PIF, pitch primer, red team (run on the member's own daily budget) ----
const { ask } = require("../lib/agents/workflows/ask");
const { pitchPrimer, redTeam } = require("../lib/agents/workflows/pitch");

async function memberRun(req, res, workflow, symbol, fn) {
  if (aiOff.guard(res)) return;
  try {
    const out = await runs.run({ workflow, memberId: req.member.id, symbol }, fn);
    res.json({ runId: out.runId, output: out.output, costUsd: out.costUsd });
  } catch (err) {
    res.status(err.status || 502).json({ error: err.message, runId: err.runId || null, code: err.code });
  }
}

// DEPRECATED: the single-shot Ask. The UI uses conversations (POST /api/ask/threads) now and no longer links here;
// the endpoint stays for old clients and scripts.
router.post("/agents/ask", requireAi, (req, res) => (res.set("Deprecation", "true"), memberRun(req, res, "ask_pif", null, (ctx) => ask({ question: req.body?.question }, ctx))));

// Past questions, newest first. ?limit= (max 100, default 30); ?before=<runId> for the next page (nextCursor).
router.get("/agents/asks", requireAi, async (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
  const before = Number(req.query.before) > 0 ? Number(req.query.before) : null;
  const rows = await adb.many(`SELECT id, status, output, error, costUsd, createdAt FROM agent_runs WHERE workflow = 'ask_pif' AND memberId = ? ${before ? "AND id < ?" : ""} ORDER BY id DESC LIMIT ?`, [req.member.id, ...(before ? [before] : []), limit + 1]);
  const more = rows.length > limit;
  if (more) rows.pop();
  res.json({ nextCursor: more ? rows[rows.length - 1].id : null, asks: rows.map((r) => ({ runId: r.id, status: r.status, error: require("../lib/llm/quota").safeText(r.error), costUsd: r.costUsd, createdAt: r.createdAt, output: r.output ? JSON.parse(r.output) : null })) });
});

router.post("/agents/primer", requireAi, (req, res) => {
  const symbol = String(req.body?.symbol || "").toUpperCase().trim();
  if (!/^[A-Z0-9.\-]{1,12}$/.test(symbol)) return res.status(400).json({ error: "A ticker is required." });
  return memberRun(req, res, "pitch_primer", symbol, (ctx) => pitchPrimer({ symbol }, ctx));
});

router.get("/pitches/:id/red-team", requireAi, async (req, res) => {
  const id = Number(req.params.id);
  const rows = await adb.many("SELECT id, status, output, error, costUsd, createdAt FROM agent_runs WHERE workflow = 'red_team' AND status = 'done' ORDER BY id DESC LIMIT 50");
  const hit = rows.find((r) => JSON.parse(r.output || "{}").pitchId === id);
  // The pitch id lives inside the event payload JSON: read it in JS (json_extract is SQLite-only).
  const live = await adb.many("SELECT e.payload FROM agent_runs r JOIN agent_events e ON e.id = r.eventId WHERE r.workflow = 'red_team' AND r.status = 'running'");
  const running = live.filter((x) => { try { return JSON.parse(x.payload || "{}").pitchId === id; } catch { return false; } }).length;
  res.json({ report: hit ? { runId: hit.id, createdAt: hit.createdAt, costUsd: hit.costUsd, ...JSON.parse(hit.output) } : null, running: running > 0 });
});

router.post("/pitches/:id/red-team", requireAi, async (req, res) => {
  const p = await adb.one("SELECT id, symbol FROM pitches WHERE id = ?", [Number(req.params.id)]);
  if (!p) return res.status(404).json({ error: "Pitch not found." });
  return memberRun(req, res, "red_team", p.symbol, (ctx) => redTeam({ payload: { pitchId: p.id } }, ctx));
});
