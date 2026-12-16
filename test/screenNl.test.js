process.env.FINVIZ_MIN_INTERVAL_MS = process.env.FINVIZ_MIN_INTERVAL_MS || "5"; // tests: do not wait the real 5 s between Finviz calls
require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const { saveSnapshot, runScreen, parseFilters, _reset: resetScreen } = require("../lib/data/screen");
const nl = require("../lib/data/screenNl");

const row = (symbol, o) => ({ symbol, source: "finviz", as_of: "2026-12-05T21:30:00Z", license: "internal", country: "USA", ...o });
test.before(async () => {
  await require("../lib/db/bootstrap").bootstrap();
  await saveSnapshot([
    row("BK1", { sector: "Financial", industry: "Banks - Regional", marketCap: 1.2e9, pe: 9, ps: 2, dividendYield: 3.4, profitMargin: 22 }),
    row("BK2", { sector: "Financial", industry: "Banks - Diversified", marketCap: 900e6, pe: 14, ps: 3, dividendYield: 2.1, profitMargin: 18 }),
    row("INS", { sector: "Financial", industry: "Insurance - Diversified", marketCap: 40e9, pe: 20, ps: 1, dividendYield: 1.5, profitMargin: 9 }),
    row("SW1", { sector: "Technology", industry: "Software - Application", marketCap: 5e9, pe: null, ps: 9, profitMargin: -12 }),
  ]);
  resetScreen(); nl._reset();
});

const reply = (json) => async () => ({ json, text: JSON.stringify(json), model: "stub", usage: { input: 1, output: 1 }, costUsd: 0 });

test("the schema is valid for strict structured outputs: every object lists all its properties as required", () => {
  const walk = (s) => {
    if (s.type === "object") { assert.deepStrictEqual([...s.required].sort(), Object.keys(s.properties).sort()); assert.strictEqual(s.additionalProperties, false); Object.values(s.properties).forEach(walk); }
    if (s.type === "array") walk(s.items);
  };
  walk(nl.SCHEMA);
});

test("the prompt carries the fields, the stored industry names and the house definitions", async () => {
  const { values } = await require("../lib/data/screen").fieldInfo();
  const p = nl.systemPrompt(values);
  for (const s of ["dividendYield", "Banks - Regional", "cheapest 30% of its sector", "percent points"]) assert.ok(p.includes(s), s);
});

test("model output is validated: names matched to stored values, unknown names and fields dropped with a reason", async () => {
  const { values } = await require("../lib/data/screen").fieldInfo();
  const out = nl.fromModel({ filters: [
    { field: "industry", op: "in", values: ["banks - regional", "Banks - Diversified", "Banks - Imaginary"] },
    { field: "marketCap", op: "between", values: ["300000000", "2B"] },
    { field: "dividendYield", op: "min", values: ["3"] },
    { field: "pe", op: "min", values: ["lots"] },
  ], sort: { field: "dividendYield", dir: "desc" } }, values);
  assert.deepStrictEqual(out.filters, [
    { field: "industry", op: "in", value: ["Banks - Regional", "Banks - Diversified"] },
    { field: "marketCap", op: "between", value: [300e6, 2e9] },
    { field: "dividendYield", op: "min", value: 3 },
  ]);
  assert.strictEqual(out.sort, "-dividendYield");
  assert.strictEqual(out.dropped.length, 2);
  assert.match(out.dropped[0], /Banks - Imaginary/);
  const r = await runScreen({ filters: out.filters });
  assert.deepStrictEqual(r.rows.map((x) => x.symbol), ["BK1"]);
});

test("translate sends the current screen for follow-ups, caches repeats, and caps each member per day", async () => {
  nl._reset();
  let calls = 0, lastUser = "";
  const complete = async (req) => { calls++; lastUser = req.user; assert.strictEqual(req.tier, "cheap"); return reply({ isScreen: true, filters: [{ field: "sector", op: "in", values: ["Financial"] }], sort: { field: "", dir: "desc" }, assumptions: [], unmapped: ["AI exposure: no data"] })(); };
  const a = await nl.translate({ text: "now only financials", current: ["pe:max:20"], memberId: 7 }, { complete });
  assert.match(lastUser, /Current screen: pe:max:20/);
  assert.deepStrictEqual([a.filters.length, a.sort, a.unmapped[0], a.cached], [1, null, "AI exposure: no data", false]);
  const b = await nl.translate({ text: "Now only  financials", current: ["pe:max:20"], memberId: 7 }, { complete });
  assert.deepStrictEqual([calls, b.cached], [1, true]);
  for (let i = 0; i < 40; i++) await nl.translate({ text: `query ${i}`, memberId: 9 }, { complete });
  await assert.rejects(nl.translate({ text: "one more", memberId: 9 }, { complete }), (e) => e.status === 429);
  await assert.rejects(nl.translate({ text: "x", memberId: 1 }, { complete }), (e) => e.status === 400);
});

test("a question is not turned into a screen", async () => {
  nl._reset();
  const r = await nl.translate({ text: "should we buy NVDA?" }, { complete: reply({ isScreen: false, filters: [], sort: { field: "", dir: "desc" }, assumptions: [], unmapped: [] }) });
  assert.deepStrictEqual([r.isScreen, r.filters.length], [false, 0]);
});

test("sector ranks: cheapest P/E in the sector is 0, the most expensive 100, blanks stay blank", async () => {
  const r = await runScreen({ filters: parseFilters([{ field: "sector", op: "in", value: ["Financial"] }]).filters, sort: "pePctile" });
  assert.deepStrictEqual(r.rows.map((x) => [x.symbol, x.pePctile]), [["BK1", 0], ["BK2", 50], ["INS", 100]]);
  const sw = (await runScreen({ filters: parseFilters([{ field: "sector", op: "in", value: ["Technology"] }]).filters })).rows[0];
  assert.strictEqual(sw.pePctile, null);
});

// Golden set against the real model: LIVE=1 with OPENAI_API_KEY. Each case lists fields the answer must use.
const GOLDEN = require("./fixtures/screen-nl-golden.json");
test("golden plain-English screens (live model)", { skip: !(process.env.LIVE && process.env.OPENAI_API_KEY) }, async () => {
  nl._reset();
  const misses = [];
  for (const c of GOLDEN) {
    const r = await nl.translate({ text: c.q });
    const used = new Set(r.filters.map((f) => f.field));
    if (c.isScreen === false ? r.isScreen : !c.fields.every((f) => used.has(f))) misses.push(`${c.q} -> ${[...used].join(",")}`);
  }
  assert.ok(misses.length <= Math.floor(GOLDEN.length * 0.1), `missed ${misses.length}/${GOLDEN.length}:\n${misses.join("\n")}`);
});
