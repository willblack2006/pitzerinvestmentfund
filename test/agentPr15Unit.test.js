// PR-15 (in process): cancelling a live run, and the budget wrapper on the Anthropic provider.
require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert/strict");
delete process.env.OPENAI_API_KEY;
const adb = require("../lib/db");
const { setSettings } = require("../lib/settings");
test.before(async () => { await require("../lib/db/bootstrap").bootstrap(); await setSettings({ aiMonthlyCapUsd: 25, aiMemberDailyUsd: 5 }); });

test("cancel: the run ends cancelled, cost so far is kept, others can't cancel it", async () => {
  const runs = require("../lib/agents/runs");
  const { sqlNow } = require("../lib/db/time");
  
  let ctx, runId;
  const done = runs.run({ workflow: "ask_pif", memberId: null, onCreate: (id, c) => { runId = id; ctx = c; } }, async (c) => {
    c.cost = 0.0123; c.save();
    await new Promise((r) => setTimeout(r, 200));
    c.checkCancelled(); // what turn() and tool() do before each call
    return { never: true };
  }).catch((e) => e);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(await runs.cancelRun(runId), "cancelled");
  await done;
  const row = await adb.one("SELECT status, error, costUsd FROM agent_runs WHERE id = ?", [runId]);
  assert.equal(row.status, "failed"); // stored as failed + "Stopped.", reported as cancelled
  assert.equal(row.error, "Stopped.");
  assert.equal(runs.runStatusOf(row), "cancelled");
  assert.ok(Math.abs(row.costUsd - 0.0123) < 1e-9);
  assert.ok(ctx.cancelled);
});

test("a run checks for cancel before every model call", async () => {
  const { RunContext, RunCancelledError } = require("../lib/agents/runs");
  const c = new RunContext(1, {});
  c.cancel();
  await assert.rejects(() => c.turn({ input: [{ role: "user", content: "x" }] }), RunCancelledError);
  await assert.rejects(() => c.tool("get_holdings", {}), RunCancelledError);
});

test("budget wrapper: the Anthropic provider checks the cap first and logs its cost", async () => {
  const llm = require("../lib/llm");
  process.env.ANTHROPIC_API_KEY = "k";
  delete process.env.LLM_PRICES_JSON;
  assert.equal(require("../lib/llm/providers").anyConfigured(), true);
  let calls = 0;
  const fetchImpl = async () => { calls++; return { ok: true, status: 200, json: async () => ({ model: "claude-sonnet-5-5", stop_reason: "end_turn", content: [{ type: "text", text: "hi" }], usage: { input_tokens: 1000, output_tokens: 100 } }) }; };
  const before = await adb.one("SELECT COUNT(*) AS c FROM agent_runs WHERE provider = 'anthropic'");
  const out = await llm.providers.anthropic.complete({ model: "claude-sonnet-5-5", system: "s", user: "u", feature: "t" }, { fetchImpl });
  assert.ok(out.costUsd > 0, "built-in price table");
  const row = await adb.one("SELECT costUsd, workflow FROM agent_runs WHERE provider = 'anthropic' ORDER BY id DESC LIMIT 1");
  assert.ok(Math.abs(row.costUsd - out.costUsd) < 1e-12);
  assert.equal(Number((await adb.one("SELECT COUNT(*) AS c FROM agent_runs WHERE provider = 'anthropic'")).c), Number(before.c) + 1);
  // Over the monthly cap: refused before any request goes out.
  const { setSettings } = require("../lib/settings");
  await setSettings({ aiMonthlyCapUsd: 0.000001 });
  await assert.rejects(() => llm.providers.anthropic.complete({ model: "claude-sonnet-5-5", system: "s", user: "u" }, { fetchImpl }), /monthly AI budget/);
  assert.equal(calls, 1);
  await setSettings({ aiMonthlyCapUsd: 25 });
  // One retry on 429, then success.
  let n = 0;
  const flaky = async () => (++n === 1 ? { ok: false, status: 429, json: async () => ({}) } : fetchImpl());
  const r = await llm.providers.anthropic.complete({ model: "claude-sonnet-5-5", system: "s", user: "u" }, { fetchImpl: flaky, sleep: async () => {} });
  assert.equal(r.text, "hi");
  assert.equal(n, 2);
  // LLM_PRICES_JSON still wins.
  process.env.LLM_PRICES_JSON = JSON.stringify({ "claude-sonnet-5-5": { input: 100, output: 0 } });
  assert.equal(llm.providers.anthropic.price("claude-sonnet-5-5").input, 100);
  delete process.env.LLM_PRICES_JSON; delete process.env.ANTHROPIC_API_KEY;
});

