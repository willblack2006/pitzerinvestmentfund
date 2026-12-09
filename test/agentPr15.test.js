// PR-15: cancel endpoint, AI-off shape, budget wrapper on every provider, built-in dry-run message, history paging.
const test = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("./helpers");

let s;
let seeded = {};
// The server holds read snapshots, so every row the tests need is written once, up front, before it reads anything.
test.before(async () => {
  delete process.env.OPENAI_API_KEY; delete process.env.ANTHROPIC_API_KEY;
  s = await startServer({ shareDb: true });
  await s.ensureAdmin();
  const admin = await s.dbOne("SELECT id FROM members WHERE isAdmin = 1");
  seeded.runningId = Number((await s.dbRun("INSERT INTO agent_runs (workflow, memberId, status, costUsd) VALUES ('ask_pif', ?, 'running', 0.0123)", [admin.id])).lastInsertRowid);
  for (let i = 0; i < 35; i++) {
    await s.dbRun("INSERT INTO agent_runs (workflow, memberId, status, output) VALUES ('ask_pif', ?, 'done', ?)", [admin.id, JSON.stringify({ question: `q${i}`, answer: "a" })]);
    await s.dbRun("INSERT INTO ask_threads (memberId, title) VALUES (?, ?)", [admin.id, `thread ${i}`]);
  }
  const out = { question: "Is NVDA cheap?", answer: "It trades at 30x [1].", claims: [{ text: "P/E 30", source_url: "#/research/NVDA", sourced: true }] };
  seeded.exportId = Number((await s.dbRun("INSERT INTO agent_runs (workflow, memberId, status, output, costUsd) VALUES ('ask_pif', ?, 'done', ?, 0.02)", [admin.id, JSON.stringify(out)])).lastInsertRowid);
});
test.after(async () => { await s.stop(); });

test("AI off: one response shape that names no env var, and the session says so", async () => {
  await s.ensureAdmin();
  const r = await s.api("/api/ask/threads", { method: "POST", auth: true, body: { question: "What is NVDA's P/E?" } });
  assert.equal(r.status, 503);
  assert.deepEqual(r.body, { code: "ai_off", error: "Ask PIF is switched off right now. An admin can turn it on." });
  const r2 = await s.api("/api/agents/primer", { method: "POST", auth: true, body: { symbol: "NVDA" } });
  assert.equal(r2.body.code, "ai_off");
  assert.doesNotMatch(JSON.stringify(r.body), /OPENAI|API_KEY/);
  assert.equal((await s.api("/api/auth/session", { auth: true })).body.aiConfigured, false);
});

test("cancel endpoint: owner or admin only; a run no process owns is closed as cancelled with its cost kept", async () => {
  const id = seeded.runningId;
  const other = await s.createMember("Other");
  assert.equal((await s.api(`/api/agents/runs/${id}/cancel`, { method: "POST", member: other.cookie })).status, 403); // no AI access
  assert.equal((await s.api(`/api/agents/runs/99999/cancel`, { method: "POST", auth: true })).status, 404);
  const res = await s.api(`/api/agents/runs/${id}/cancel`, { method: "POST", auth: true });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "cancelled");
  const row = (await s.api(`/api/agents/runs/${id}`, { auth: true })).body;
  assert.equal(row.status, "cancelled");
  assert.ok(Math.abs(row.costUsd - 0.0123) < 1e-9);
  assert.equal((await s.api(`/api/agents/runs/${id}/cancel`, { method: "POST", auth: true })).body.status, "cancelled");
});

test("dry-run of a built-in agent says it has no spec", async () => {
  const builtin = await s.dbOne("SELECT id FROM agents WHERE kind = 'builtin' LIMIT 1");
  const r = await s.api(`/api/platform/agents/${builtin.id}/dry-run`, { method: "POST", auth: true, body: { days: 30 } });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "Built-in agents don't have a spec; open their own page.");
});

test("history pages past 30 and the single-shot list keeps working", async () => {
  const p1 = (await s.api("/api/agents/asks", { auth: true })).body;
  assert.equal(p1.asks.length, 30);
  assert.ok(p1.nextCursor);
  const p2 = (await s.api(`/api/agents/asks?before=${p1.nextCursor}`, { auth: true })).body;
  assert.ok(p2.asks.length >= 5 && p2.nextCursor == null); // 36 runs: 30 + 6 (one is the running one)
  assert.ok(p2.asks.every((a) => a.runId < p1.nextCursor));
  const t1 = (await s.api("/api/ask/threads?limit=30", { auth: true })).body;
  assert.equal(t1.threads.length, 30);
  assert.equal(t1.nextOffset, 30);
  const t2 = (await s.api(`/api/ask/threads?limit=30&offset=${t1.nextOffset}`, { auth: true })).body;
  assert.equal(t2.threads.length, 5);
  assert.equal(t2.nextOffset, null);
  assert.equal(new Set([...t1.threads, ...t2.threads].map((t) => t.id)).size, 35);
});

test("export as Markdown carries the sources; @compare becomes a compare question", async () => {
  const id = seeded.exportId;
  const res = await fetch(`${s.base}/api/agents/runs/${id}/export.md?download=1`, { headers: { Cookie: await s.ensureAdmin() } });
  assert.match(res.headers.get("content-disposition"), /attachment/);
  const md = await res.text();
  assert.match(md, /^# Is NVDA cheap\?/);
  assert.match(md, /\[source\]\(#\/research\/NVDA\)/);
  const threads = require("../lib/agents/askThreads");
  assert.deepEqual(threads.parseMention("@compare NVDA AMD"), { slug: "compare", rest: "NVDA AMD" });
});
