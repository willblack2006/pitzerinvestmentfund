require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const llm = require("../lib/llm");
const { evalRoute, resolve, demote, list } = llm.routes;

test.before(async () => { await require("../lib/db/bootstrap").bootstrap(); });
const cases = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => ({ n }));
const ok = async () => "fine";

test("a feature uses the tier default until a route is promoted", async () => {
  delete process.env.AGENT_MODEL_MID;
  assert.deepStrictEqual(await resolve("flash", "mid"), { provider: "openai", model: "gpt-6.1-sol", source: "default" });
});

test("a candidate without a known price is rejected even when every case passes", async () => {
  delete process.env.LLM_PRICES_JSON;
  const r = await evalRoute({ feature: "flash", provider: "anthropic", model: "claude-mystery-9", cases, run: ok, score: () => true });
  assert.strictEqual(r.status, "rejected");
  assert.match(r.note, /no known price/);
});

test("a priced candidate under the bar is rejected; at the bar it is promoted and used", async () => {
  process.env.LLM_PRICES_JSON = JSON.stringify({ "claude-haiku-5-5": { input: 1, output: 5 } });
  process.env.ANTHROPIC_API_KEY = "k";
  const low = await evalRoute({ feature: "flash", provider: "anthropic", model: "claude-haiku-5-5", cases, run: ok, score: (c) => c.n <= 8 });
  assert.strictEqual(low.status, "rejected");
  assert.strictEqual((await resolve("flash", "mid")).source, "default");
  const good = await evalRoute({ feature: "flash", provider: "anthropic", model: "claude-haiku-5-5", cases, run: ok, score: (c) => c.n <= 9 });
  assert.strictEqual(good.status, "promoted");
  assert.deepStrictEqual(await resolve("flash", "mid"), { provider: "anthropic", model: "claude-haiku-5-5", source: "route" });
  await demote("flash");
  assert.strictEqual((await resolve("flash", "mid")).source, "default");
  assert.strictEqual((await list())[0].status, "demoted");
});

test("a case that throws keeps the route from being promoted", async () => {
  const r = await evalRoute({ feature: "ask", provider: "anthropic", model: "claude-haiku-5-5", cases, run: async (c) => { if (c.n === 3) throw new Error("boom"); return 1; }, score: () => true });
  assert.strictEqual(r.status, "rejected");
});

test("anthropic provider: structured output via forced tool call, cost from the price table", async () => {
  process.env.LLM_PRICES_JSON = JSON.stringify({ "claude-haiku-5-5": { input: 1, output: 5 } });
  process.env.ANTHROPIC_API_KEY = "k";
  let sent;
  const fetchImpl = async (url, init) => { sent = JSON.parse(init.body); return { ok: true, json: async () => ({ model: "claude-haiku-5-5", stop_reason: "tool_use", content: [{ type: "tool_use", input: { answer: "x" } }], usage: { input_tokens: 1000, output_tokens: 200 } }) }; };
  const out = await llm.providers.anthropic.complete({ model: "claude-haiku-5-5", system: "s", user: "u", schema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] } }, { fetchImpl });
  assert.deepStrictEqual(out.json, { answer: "x" });
  assert.strictEqual(sent.tool_choice.type, "tool");
  assert.ok(Math.abs(out.costUsd - (1000 * 1 + 200 * 5) / 1e6) < 1e-12);
});

test("agent runs use the feature's promoted OpenAI route, an eval override wins, other providers are ignored", async () => {
  const { RunContext } = require("../lib/agents/runs");
  process.env.OPENAI_API_KEY ||= "test-key";
  const ctx = new RunContext(1, { workflow: "route_probe" });
  assert.strictEqual(await ctx.modelFor("cheap"), "gpt-6-luna");
  await llm.routes.record({ feature: "route_probe", tier: "cheap", provider: "openai", model: "gpt-6.1-terra", status: "promoted", passRate: 1, cases: 5 });
  assert.strictEqual(await ctx.modelFor("cheap"), "gpt-6.1-terra");
  ctx.modelOverride = "gpt-6-astra";
  assert.strictEqual(await ctx.modelFor("cheap"), "gpt-6-astra");
  ctx.modelOverride = null;
  await llm.routes.record({ feature: "route_probe", tier: "cheap", provider: "anthropic", model: "claude-haiku-5-5", status: "promoted", passRate: 1, cases: 5 });
  assert.strictEqual(await ctx.modelFor("cheap"), "gpt-6-luna");   // the loop can't speak to Anthropic, so the tier default stays
});

test("every golden case file has at least 5 cases and is ready to run offline", () => {
  const evals = require("../lib/agents/evalAgents");
  for (const f of evals.loadCaseFiles()) {
    assert.ok(f.cases.length >= 5, `${f.agent} has ${f.cases.length} cases`);
    assert.ok(f.cases.every((c) => c.fakeModel), `${f.agent} has a live-only case`);
  }
});

test("an eval run stops starting new cases once its spend cap is reached", async () => {
  const evals = require("../lib/agents/evalAgents");
  require("../lib/agents/workflows");
  await require("../lib/settings").setSettings({ aiMonthlyCapUsd: 100, aiMemberDailyUsd: 100 });
  const notes = [];
  const results = await evals.runAll({ mode: "fake", only: ["filing_flash"], maxUsd: 0.0001, onResult: (r) => r.skipped && notes.push(r.notes[0]) });
  assert.strictEqual(results.length, 1);
  assert.strictEqual(notes.length, 4);
  assert.match(notes[0], /spend cap/);
});
