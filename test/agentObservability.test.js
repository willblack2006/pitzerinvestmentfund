// WS8: run traces, per-agent stats, fund AI spend, health alerts and feedback reasons.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pif-obs-")), "obs.db");
process.env.OPENAI_API_KEY = "test-key";

const express = require("express");
const db = require("../db");
const adb = require("../lib/db");
const runs = require("../lib/agents/runs");
const tools = require("../lib/agents/tools");
const metrics = require("../lib/agents/metrics");
const health = require("../lib/agents/health");
const { setSettings } = require("../lib/settings");
const { createSession } = require("../middleware/auth");

// Built-in agents (WS1 seeds one per workflow) are keyed a<id>; otherwise w<workflow>.
const keyFor = async (w) => { try { const a = await adb.one("SELECT id FROM agents WHERE workflow = ? AND kind = 'builtin'", [w]); if (a) return `a${a.id}`; } catch { /* no agents table */ } return `w${w}`; };
const iso = (d) => d.toISOString();
const sql = (d) => d.toISOString().replace("T", " ").slice(0, 19);

async function insertRun({ workflow = "filing_flash", status = "done", costUsd = 0.01, createdAt, finishedAt, steps = [], memberId = null, model = "gpt-6.1-sol", output = null, error = null }) {
  return Number((await adb.run(`INSERT INTO agent_runs (workflow, status, costUsd, createdAt, finishedAt, steps, memberId, model, output, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [workflow, status, costUsd, createdAt, finishedAt, JSON.stringify(steps), memberId, model, output ? JSON.stringify(output) : null, error])).lastInsertRowid);
}

test.before(async () => { await require("../lib/db/bootstrap").bootstrap(); });
test.beforeEach(async () => {
  await adb.exec("DELETE FROM agent_feedback; DELETE FROM agent_runs; DELETE FROM notifications;");
  try { await adb.exec("DELETE FROM agent_health_alerts;"); } catch { /* created lazily */ }
  await setSettings({ aiMonthlyCapUsd: 10, aiMemberDailyUsd: 5 });
});

test("trace: waterfall from steps with durations, tokens, cost and verification", async () => {
  const t0 = new Date("2026-11-19T12:00:00Z");
  const at = (ms) => iso(new Date(t0.getTime() + ms));
  const steps = [
    { at: at(2000), kind: "model", ms: 1900, costUsd: 0.002, model: "gpt-6.1-sol", input: 1000, cached: 0, output: 50, toolCalls: ["get_quote", "get_filings"] },
    { at: at(2600), kind: "tool", name: "get_quote", args: { symbol: "NVDA" }, ok: true, ms: 500, preview: "{\"price\":180}" },
    { at: at(2700), kind: "tool", name: "get_filings", args: { symbol: "NVDA" }, ok: false, error: "SEC down", ms: 650 },
    { at: at(5000), kind: "model", model: "gpt-6.1-sol", input: 2000, cached: 1000, output: 300 }, // legacy: no ms/cost
    { at: at(5100), kind: "review", note: "Numbers not backed: 42%" },
    { at: at(5200), kind: "memory_read", label: "Recalled 3 notes", count: 3 },
  ];
  const id = await insertRun({ createdAt: sql(t0), finishedAt: sql(new Date(t0.getTime() + 6000)), steps, costUsd: 0.01,
    output: { claims: [{ text: "a", quote: "x", verified: true, sourced: true }, { text: "b", quote: "y", verified: false, sourced: false }], unbackedNumbers: ["42%"] } });
  const tr = await metrics.trace(await runs.getRun(id));
  assert.equal(tr.spans.length, 6);
  const [m1, q, f, m2, rv, mem] = tr.spans;
  assert.equal(m1.start, 100); assert.equal(m1.ms, 1900); assert.equal(m1.costUsd, 0.002); assert.equal(m1.estimated, false);
  assert.equal(q.start, 2100); assert.equal(q.preview, "{\"price\":180}");
  assert.equal(f.ok, false); assert.equal(f.error, "SEC down");
  assert.equal(m2.estimated, true, "legacy model step duration is inferred");
  assert.equal(m2.ms, 2300, "since the previous step ended");
  assert.ok(Math.abs(m2.costUsd - (1000 * 2 + 1000 * 0.2 + 300 * 10) / 1e6) < 1e-9, "legacy cost priced from tokens");
  assert.equal(rv.label, "Self-check sent back");
  assert.equal(mem.label, "Recalled 3 notes"); assert.equal(mem.detail.count, 3);
  assert.equal(tr.totals.modelTurns, 2); assert.equal(tr.totals.toolErrors, 1); assert.equal(tr.totals.durationMs, 6000);
  assert.deepEqual(tr.totals.tokens, { input: 3000, cached: 1000, output: 350 });
  assert.equal(tr.verification.quotesChecked, 2); assert.equal(tr.verification.quotesVerified, 1);
  assert.equal(tr.verification.claimsSourced, 1); assert.equal(tr.verification.revised, true);
});

test("RunContext logs duration, cost and a tool preview on each step", async () => {
  const realFetch = global.fetch;
  tools.setBaseUrl("http://app.test");
  const replies = [
    { model: "gpt-6.1-sol", status: "completed", usage: { input_tokens: 400, output_tokens: 20 }, output: [{ type: "function_call", call_id: "c1", name: "get_holdings", arguments: "{}" }] },
    { model: "gpt-6.1-sol", status: "completed", usage: { input_tokens: 600, output_tokens: 40 }, output: [{ type: "message", content: [{ type: "output_text", text: "done" }] }] },
  ];
  global.fetch = async (url) => String(url).startsWith("https://api.openai.com/") ? new Response(JSON.stringify(replies.shift()), { status: 200 })
    : new Response(JSON.stringify([{ symbol: "NVDA", price: 181.2 }]), { status: 200 });
  try {
    const out = await runs.run({ workflow: "test_trace" }, (ctx) => ctx.agent({ system: "s", user: "u", tools: ["get_holdings"], maxSteps: 3 }));
    const r = await runs.getRun(out.runId);
    const model = r.steps.filter((s) => s.kind === "model");
    assert.equal(model.length, 2);
    assert.ok(model.every((s) => Number.isFinite(s.ms) && s.costUsd > 0));
    assert.ok(Math.abs(model[0].costUsd + model[1].costUsd - r.costUsd) < 1e-12, "step costs add up to the run");
    const tool = r.steps.find((s) => s.kind === "tool");
    assert.ok(Number.isFinite(tool.ms)); assert.match(tool.preview, /181\.2/);
  } finally { global.fetch = realFetch; }
});

test("stats: success rate, latency, cost quantiles, feedback reasons and failure streak", async () => {
  const now = new Date();
  const ago = (min) => sql(new Date(now.getTime() - min * 60e3));
  await insertRun({ status: "done", costUsd: 0.01, createdAt: ago(100), finishedAt: ago(99) });
  await insertRun({ status: "done", costUsd: 0.03, createdAt: ago(90), finishedAt: ago(88) });
  const f1 = await insertRun({ status: "failed", costUsd: 0.002, createdAt: ago(80), finishedAt: ago(80), error: "boom" });
  await insertRun({ status: "failed", costUsd: 0, createdAt: ago(70), finishedAt: ago(70) });
  await insertRun({ status: "failed", costUsd: 0, createdAt: ago(60), finishedAt: ago(60) });
  await insertRun({ workflow: "macro_brief", status: "done", costUsd: 0.5, createdAt: ago(50), finishedAt: ago(49) });
  const m = Number((await adb.run("INSERT INTO members (name, role, pinHash) VALUES ('Stat Fan', 'Analyst', '')")).lastInsertRowid);
  require("../lib/schema/observability").ensure(db);
  const first = (await adb.one("SELECT id FROM agent_runs WHERE workflow = 'filing_flash' ORDER BY id LIMIT 1")).id;
  await adb.run("INSERT INTO agent_feedback (runId, memberId, verdict, reasons) VALUES (?, ?, 'useful', 'great_catch')", [first, m]);
  await adb.run("INSERT INTO agent_feedback (runId, memberId, verdict, reasons) VALUES (?, ?, 'wrong', 'wrong_number')", [f1, m]);

  const s = await metrics.agentStats("wfiling_flash", { days: 7, now });
  assert.equal(s.runs, 5); assert.equal(s.done, 2); assert.equal(s.failed, 3);
  assert.equal(s.successRate, 0.4);
  assert.equal(s.failureStreak, 3);
  assert.equal(s.latencyMs.median, 0);
  assert.equal(s.costUsd.max, 0.03);
  assert.equal(s.feedback.acceptance, 0.5);
  assert.deepEqual(s.feedback.reasons, { great_catch: 1, wrong_number: 1 });
  assert.equal(s.costPerUseful, 0.042);
  assert.equal(s.perDay.length, 8);

  const ov = await metrics.agentsOverview({ days: 7, now });
  assert.deepEqual(ov.agents.filter((a) => a.runs).map((a) => a.key).sort(), [await keyFor("filing_flash"), await keyFor("macro_brief")].sort());
  assert.equal((await metrics.agentStats(await keyFor("filing_flash"), { days: 7, now })).runs, 5, "agent key counts its workflow's runs");
  assert.equal(await metrics.agentStats("bad key!"), null);
});

test("spend: groups by agent, member and tier, projects month end and flags 80%", async () => {
  const now = new Date(Date.UTC(2026, 10, 11, 12)); // Nov 11: 10.5 days in, 30 days in month
  const m = Number((await adb.run("INSERT INTO members (name, role, pinHash) VALUES ('Spender', 'Analyst', '')")).lastInsertRowid);
  await insertRun({ workflow: "ask_pif", memberId: m, costUsd: 4, model: runs.TIERS.mid(), createdAt: "2026-11-02 10:00:00", finishedAt: "2026-11-02 10:01:00" });
  await insertRun({ workflow: "filing_flash", costUsd: 3.5, model: runs.TIERS.cheap(), createdAt: "2026-11-10 10:00:00", finishedAt: "2026-11-10 10:01:00" });
  await insertRun({ workflow: "filing_flash", costUsd: 1, model: "gpt-unknown", createdAt: "2026-10-30 10:00:00", finishedAt: "2026-10-30 10:01:00" }); // last month
  const s = await metrics.fundSpend({ now });
  assert.equal(s.month, "2026-11");
  assert.equal(s.spentUsd, 7.5); assert.equal(s.pct, 0.75);
  assert.equal(s.level, "pace", "under 80% but on pace to go over");
  assert.ok(s.projectedUsd > 10);
  assert.equal(s.byAgent[0].key, await keyFor("ask_pif"));
  assert.equal(s.byMember.find((x) => x.key === m).name, "Spender");
  assert.deepEqual(s.byTier.map((t) => t.key).sort(), ["cheap", "mid"]);
  assert.equal(s.byDay.length, 11); assert.equal(s.byDay.at(-1).cumulativeUsd, 7.5);
  assert.equal(s.top[0].costUsd, 4);
  await setSettings({ aiMonthlyCapUsd: 9 });
  assert.equal((await metrics.fundSpend({ now })).level, "warn");
});

test("health: failure streak and fund budget alert once, to admins, with an inbox notification", async () => {
  const now = new Date();
  const ago = (min) => sql(new Date(now.getTime() - min * 60e3));
  const admin = Number((await adb.run("INSERT INTO members (name, role, pinHash, isAdmin, passwordHash) VALUES ('Health Admin', 'Admin', '', 1, 'x')")).lastInsertRowid);
  for (let i = 0; i < 3; i++) await insertRun({ workflow: "weekly_memo", status: "failed", costUsd: 0, createdAt: ago(30 - i), finishedAt: ago(30 - i) });
  await insertRun({ workflow: "ask_pif", status: "done", costUsd: 8.5, createdAt: ago(10), finishedAt: ago(10) });
  const kinds = (await health.findProblems({ now })).map((p) => p.kind).sort();
  assert.deepEqual(kinds, ["failure_streak", "fund_budget"]);
  const fresh = await health.check({ now });
  assert.equal(fresh.length, 2);
  assert.equal((await health.check({ now })).length, 0, "deduped");
  const notes = await adb.many("SELECT type, title, link FROM notifications WHERE memberId = ?", [admin]);
  assert.equal(notes.length, 2);
  assert.ok(notes.every((n) => n.type === "agentHealth"));
  assert.ok(notes.some((n) => n.link === "#/ai-spend"));
  const memoKey = await keyFor("weekly_memo");
  assert.ok(notes.some((n) => n.link === `#/agents/stats/${memoKey}`));
});

test("routes: trace visibility, stats, admin-only spend, feedback reasons", async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", require("../routes/agentMetrics"));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const mk = async (name, extra = "") => Number((await adb.run(`INSERT INTO members (name, role, pinHash, email, passwordHash, canUseAi${extra ? ", isAdmin" : ""}) VALUES (?, 'Analyst', '', ?, 'x', 1${extra ? ", 1" : ""})`, [name, `${name.replace(/\W/g, "")}@t.edu`])).lastInsertRowid);
  const a = await mk("Route A"), b = await mk("Route B"), admin = await mk("Route Admin", "admin");
  const cookie = async (id) => `pif_session=${await createSession(id)}`;
  const call = async (p, id, opts = {}) => {
    const r = await fetch(base + p, { ...opts, headers: { cookie: await cookie(id), "content-type": "application/json", "x-pif-app": "1" } });
    return { status: r.status, body: await r.json() };
  };
  try {
    const now = sql(new Date());
    const mine = await insertRun({ workflow: "ask_pif", memberId: a, createdAt: now, finishedAt: now, steps: [{ at: new Date().toISOString(), kind: "model", model: "gpt-6.1-sol", input: 10, output: 5 }] });
    assert.equal((await call(`/api/agents/runs/${mine}/trace`, a)).status, 200);
    assert.equal((await call(`/api/agents/runs/${mine}/trace`, b)).status, 404, "another member's question is private");
    assert.equal((await call(`/api/agents/runs/${mine}/trace`, admin)).status, 200);
    const tr = (await call(`/api/agents/runs/${mine}/trace`, a)).body;
    assert.equal(tr.spans.length, 1); assert.equal(tr.member.name, "Route A");

    assert.equal((await call("/api/admin/ai-spend", a)).status, 403);
    assert.equal((await call("/api/admin/ai-spend", admin)).status, 200);
    assert.equal((await call("/api/agents/stats", b)).body.agents[0].key, await keyFor("ask_pif"));
    assert.equal((await call(`/api/agents/stats/${await keyFor("ask_pif")}`, b)).body.recent.length, 0, "others don't see the private run list");

    const rs = await call(`/api/agents/runs/${mine}/reasons`, a, { method: "POST", body: JSON.stringify({ reasons: ["wrong_number", "bogus"] }) });
    assert.deepEqual(rs.body, { verdict: "wrong", reasons: ["wrong_number"] });
    const tr2 = (await call(`/api/agents/runs/${mine}/trace`, a)).body;
    assert.equal(tr2.feedback.mine, "wrong"); assert.deepEqual(tr2.feedback.myReasons, ["wrong_number"]);
    assert.equal((await call(`/api/agents/runs/${mine}/reasons`, b, { method: "POST", body: JSON.stringify({ reasons: ["great_catch"] }) })).status, 404);
  } finally { server.close(); }
});

test("evals: golden cases lint clean and pass offline with scripted replies", async () => {
  const evals = require("../lib/agents/evalAgents");
  require("../lib/agents/workflows");
  const files = evals.loadCaseFiles();
  assert.ok(files.length >= 2);
  assert.deepEqual(files.flatMap((f) => evals.lint(f, require("../lib/agents").registered())), []);
  await setSettings({ aiMonthlyCapUsd: 100, aiMemberDailyUsd: 100 });
  const results = await evals.runAll({ mode: "fake" });
  assert.ok(results.length >= 3);
  for (const r of results) assert.equal(r.pass, true, `${r.agent}/${r.id}: ${r.notes.join("; ")}`);
  if (adb.driver === "postgres") { // evals.save writes through an explicit SQLite connection (scripts/eval-agents.js), so write the same rows with adb
    for (const r of results) await adb.run("INSERT INTO agent_eval_results (agent, caseId, mode, pass, checks, costUsd, runId, error, createdAt) VALUES (?, ?, 'fake', ?, ?, ?, ?, ?, ?)",
      [r.agent, r.id, r.pass ? 1 : 0, JSON.stringify({ checks: r.checks, notes: r.notes }), r.costUsd || 0, r.runId || null, r.error || null, sql(new Date())]);
  } else evals.save(db, results, "fake");
  const ff = await metrics.agentStats(await keyFor("filing_flash"), { days: 2 });
  assert.equal(ff.lastEval.cases, 5); assert.equal(ff.lastEval.passed, 5);
});

test("evals: a made-up quote and a wrong headline fail their checks", async () => {
  const evals = require("../lib/agents/evalAgents");
  const file = evals.loadCaseFiles(undefined, ["filing_flash"])[0];
  const c = JSON.parse(JSON.stringify(file.cases[0]));
  const j = c.fakeModel[0].json;
  j.headline = "Quarterly dividend raised";
  j.points = j.points.map((p) => ({ ...p, quote: "The company is thrilled with its record quarter." }));
  const r = await evals.runCase(file, c, { mode: "fake" });
  assert.equal(r.pass, false);
  assert.equal(r.checks.match, false);
  assert.equal(r.checks.verified, false);
  const s = evals.score({ id: "x", expect: { status: "done", maxCostUsd: 0.01, toolsUsed: ["get_holdings"] } }, { status: "failed", error: "boom", output: null, steps: [], costUsd: 0.02 });
  assert.deepEqual(s.checks, { status: false, cost: false, tools: false });
});
