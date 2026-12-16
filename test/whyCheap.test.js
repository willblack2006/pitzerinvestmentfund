process.env.FINVIZ_MIN_INTERVAL_MS = process.env.FINVIZ_MIN_INTERVAL_MS || "5"; // tests: do not wait the real 5 s between Finviz calls
require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const { saveSnapshot, _reset } = require("../lib/data/screen");

const row = (symbol, o) => ({ symbol, source: "finviz", as_of: "2026-12-05T21:30:00Z", license: "internal", ...o });
test.before(async () => {
  await require("../lib/db/bootstrap").bootstrap();
  await saveSnapshot([
    row("CHP", { name: "Cheap Co", sector: "Industrials", industry: "Railroads", marketCap: 5e9, pe: 8, ps: 1, pb: 1.2, price: 30, shortFloat: 12 }),
    row("MID", { name: "Mid Co", sector: "Industrials", industry: "Railroads", marketCap: 9e9, pe: 16, ps: 2, pb: 2, price: 50 }),
    row("EXP", { name: "Pricey Co", sector: "Industrials", industry: "Airlines", marketCap: 20e9, pe: 30, ps: 4, pb: 5, price: 80 }),
  ]);
  _reset();
});

test("valuation context compares the stock with its industry and sector medians", async () => {
  const { valuationContext } = require("../lib/agents/workflows/whyCheap");
  const v = await valuationContext("CHP");
  assert.deepStrictEqual([v.stock.pe, v.stock.pePctile, v.industryMedians.pe, v.industryMedians.stocks, v.sectorMedians.pe], [8, 0, 12, 2, 16]);
  assert.match((await valuationContext("NOPE")).error, /not in the stored universe/);
});

test("investigate gathers every check, passes failures as no data, and keeps the checks in a fixed order", async () => {
  const { investigate, CHECKS } = require("../lib/agents/workflows/whyCheap");
  const calls = [];
  let prompt = "";
  const ctx = {
    step() {},
    async tool(name, args) { calls.push([name, args.symbol]); return name === "get_red_flags" ? { error: "SEC down" } : { data: { ok: name } }; },
    async ai(req) {
      prompt = req.user; assert.strictEqual(req.tier, "mid");
      return { json: { verdict: "unclear", headline: "Cheap against railroads at 99 times sales, thin evidence.", summary: "P/E 8 vs an industry median of 12.", checks: [{ key: "shorts", finding: "12% of float is short.", leans: "trap" }, { key: "valuation", finding: "P/E 8 vs 12.", leans: "discount" }], questions: ["Why do insiders sell?"] } };
    },
  };
  const out = await investigate("CHP", ctx);
  assert.deepStrictEqual(calls.map((c) => c[0]).sort(), ["get_estimate_revisions", "get_financials", "get_insider_signal", "get_news", "get_price_history", "get_red_flags"]);
  assert.match(prompt, /no data: SEC down/);
  assert.match(prompt, /"pe":8/);
  assert.deepStrictEqual(out.checks.map((c) => c.key), CHECKS.map((c) => c[0]));
  assert.deepStrictEqual([out.checks[0].leans, out.checks[5].leans, out.checks[1].leans], ["discount", "trap", "no_data"]);
  assert.match(out.checks.find((c) => c.key === "peers").link, /industry%3Ain%3ARailroads/);
  assert.deepStrictEqual(out.unbacked, ["99"]);
});

test("screen_stocks tool: validated filters, rows and a link to the same screen", async () => {
  const { TOOLS } = require("../lib/agents/tools");
  const r = await TOOLS.screen_stocks.run({ filters: [{ field: "sector", op: "in", values: ["industrials"] }, { field: "pe", op: "max", values: ["20"] }, { field: "bogus", op: "min", values: ["1"] }], sort: "pe", limit: 5 });
  assert.deepStrictEqual([r.data.matched, r.data.rows.map((x) => x.symbol), r.data.skipped.length], [2, ["CHP", "MID"], 1]);
  assert.match(r.source_url, /^#\/screen\?f=sector%3Ain%3AIndustrials&f=pe%3Amax%3A20&sort=pe$/);
});
