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
  const r = await evalRoute({ feature: "flash", provider: "anthropic", model: "claude-haiku-5-5", cases, run: ok, score: () => true });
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
