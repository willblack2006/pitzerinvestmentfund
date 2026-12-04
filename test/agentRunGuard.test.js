// Phase 5a: per-run spending cap, local schema validation with one repair, and the prompt/version trace on a run.
require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert/strict");
process.env.OPENAI_API_KEY = "test-key";

const adb = require("../lib/db");
const runs = require("../lib/agents/runs");
const { validate } = require("../lib/agents/schemaCheck");
const { setSettings } = require("../lib/settings");

const realFetch = global.fetch;
let replies = [], requests = [];
const msg = (text, usage = { input_tokens: 1000, output_tokens: 100 }) => ({ model: "gpt-6-luna", status: "completed", usage, output: [{ type: "message", content: [{ type: "output_text", text }] }] });
test.before(async () => { await require("../lib/db/bootstrap").bootstrap(); });
test.beforeEach(async () => {
  replies = []; requests = [];
  global.fetch = async (url, opts) => { requests.push(JSON.parse(opts.body)); return new Response(JSON.stringify(replies.shift()), { status: 200 }); };
  await setSettings({ aiMonthlyCapUsd: 25, aiMemberDailyUsd: 5, aiRunCapUsd: 1 });
});
test.afterEach(() => { global.fetch = realFetch; });

const SCHEMA = { type: "object", additionalProperties: false, required: ["answer", "score"], properties: { answer: { type: "string", minLength: 1 }, score: { type: "integer", minimum: 0, maximum: 10 }, tags: { type: "array", items: { type: "string" }, maxItems: 2 } } };

test("schema check: types, required, extra keys, ranges, items", () => {
  assert.deepEqual(validate(SCHEMA, { answer: "a", score: 3, tags: ["x"] }), []);
  const bad = validate(SCHEMA, { answer: "", score: 11, extra: 1, tags: ["a", "b", 3] });
  assert.ok(bad.some((p) => p.includes("$.answer")) && bad.some((p) => p.includes("$.score")) && bad.some((p) => p.includes("$.extra")) && bad.some((p) => p.includes("$.tags")));
  assert.ok(validate(SCHEMA, { answer: "a" }).some((p) => p.includes("$.score: missing")));
  assert.deepEqual(validate({ anyOf: [{ type: "string" }, { type: "null" }] }, null), []);
});

test("a malformed answer is sent back once and the repaired answer is used", async () => {
  replies = [msg(JSON.stringify({ answer: "a", score: 99 })), msg(JSON.stringify({ answer: "a", score: 7 }))];
  const r = await runs.run({ workflow: "guard_test" }, (ctx) => ctx.ai({ tier: "cheap", system: "sys", user: "u", schema: SCHEMA }));
  assert.equal(r.output.json.score, 7);
  assert.equal(requests.length, 2);
  const run = await runs.getRun(r.runId);
  assert.ok(run.steps.some((s) => s.kind === "schema" && s.ok === false));
});

test("two answers that break the schema fail the run with a clear error", async () => {
  replies = [msg(JSON.stringify({ answer: "a", score: 50 })), msg(JSON.stringify({ answer: "a", score: -1 }))];
  await assert.rejects(runs.run({ workflow: "guard_test" }, (ctx) => ctx.ai({ tier: "cheap", system: "sys", user: "u", schema: SCHEMA })), /did not match the required format/);
});

test("a run stops before its next model call once it has spent its own cap", async () => {
  await setSettings({ aiRunCapUsd: 0.0001 });
  replies = [msg("one", { input_tokens: 100000, output_tokens: 10000 }), msg("two")];
  await assert.rejects(runs.run({ workflow: "guard_test" }, async (ctx) => { await ctx.ai({ tier: "cheap", system: "s", user: "u" }); return ctx.ai({ tier: "cheap", system: "s", user: "u2" }); }), (e) => e.code === "run_cap" && /spending cap/.test(e.message));
  assert.equal(requests.length, 1);
});

test("a run records the prompt and schema hashes, the model and the agent version", async () => {
  replies = [msg(JSON.stringify({ answer: "a", score: 1 }))];
  const r = await runs.run({ workflow: "ask_pif" }, (ctx) => ctx.ai({ tier: "cheap", system: "sys", user: "u", schema: SCHEMA }));
  const row = await adb.one("SELECT agentVersion, promptHash, schemaHash, model FROM agent_runs WHERE id = ?", [r.runId]);
  assert.match(row.promptHash, /^[0-9a-f]{16}$/);
  assert.match(row.schemaHash, /^[0-9a-f]{16}$/);
  assert.equal(row.model, "gpt-6-luna");
  assert.ok(row.agentVersion >= 1);
});
