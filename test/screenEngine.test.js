process.env.FINVIZ_MIN_INTERVAL_MS = process.env.FINVIZ_MIN_INTERVAL_MS || "5"; // tests: do not wait the real 5 s between Finviz calls
require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const { saveSnapshot, runScreen, parseFilters, fromParam, toParam, fromLegacy, fieldInfo, _reset } = require("../lib/data/screen");
const { field, FIELDS } = require("../lib/data/fields");
const finviz = require("../lib/data/finviz");

const row = (symbol, o) => ({ symbol, source: "finviz", as_of: "2026-12-05T21:30:00Z", license: "internal", ...o });
test.before(async () => {
  await require("../lib/db/bootstrap").bootstrap();
  await saveSnapshot([
    row("AAA", { sector: "Financial", industry: "Banks - Regional", marketCap: 1.2e9, pe: 9.5, dividendYield: 3.4, price: 20, targetPrice: 25 }),
    row("BBB", { sector: "Financial", industry: "Banks - Regional", marketCap: 800e6, pe: 18.5, dividendYield: 2.6, price: 40, targetPrice: 38 }),
    row("CCC", { sector: "Technology", industry: "Software - Application", marketCap: 50e9, pe: null, dividendYield: null, price: 100 }),
    row("DDD", { sector: "Technology", industry: "Semiconductors", marketCap: 300e9, pe: 17, dividendYield: 0.5, price: 150 }),
  ]);
  _reset();
});

test("thresholds are exact, not rounded to Finviz buckets", async () => {
  // P/E <= 17 keeps DDD (17) and AAA (9.5) and drops BBB (18.5); Finviz's fa_pe_u20 would have kept BBB.
  const r = await runScreen({ filters: parseFilters([{ field: "pe", op: "max", value: 17 }]).filters });
  assert.deepStrictEqual(r.rows.map((x) => x.symbol).sort(), ["AAA", "DDD"]);
  // Yield >= 2.5 keeps BBB (2.6); Finviz's fa_div_o3 would have dropped it.
  const y = await runScreen({ filters: parseFilters([{ field: "dividendYield", op: "min", value: 2.5 }]).filters });
  assert.deepStrictEqual(y.rows.map((x) => x.symbol).sort(), ["AAA", "BBB"]);
});

test("a blank value fails a number filter, enums are case-insensitive, and the funnel counts each step", async () => {
  const { filters } = parseFilters([{ field: "sector", op: "in", value: ["technology"] }, { field: "pe", op: "max", value: 50 }]);
  const r = await runScreen({ filters });
  assert.deepStrictEqual(r.funnel, [{ field: "sector", count: 2 }, { field: "pe", count: 1 }]);
  assert.deepStrictEqual([r.matched, r.total, r.rows[0].symbol], [1, 4, "DDD"]);
  const not = await runScreen({ filters: parseFilters([{ field: "sector", op: "notIn", value: ["Financial"] }]).filters });
  assert.strictEqual(not.matched, 2);
});

test("sorts by any field with blanks last, and derives upside to target", async () => {
  const r = await runScreen({ sort: "pe" });
  assert.deepStrictEqual(r.rows.map((x) => x.symbol), ["AAA", "DDD", "BBB", "CCC"]);
  const u = await runScreen({ filters: parseFilters([{ field: "upside", op: "min", value: 10 }]).filters });
  assert.deepStrictEqual(u.rows.map((x) => x.symbol), ["AAA"]);
  assert.strictEqual(Math.round(u.rows[0].upside), 25);
});

test("bad filters are dropped with a reason instead of failing the screen", () => {
  const { filters, errors } = parseFilters([{ field: "nope", op: "min", value: 1 }, { field: "pe", op: "in", value: [1] }, { field: "pe", op: "min", value: "abc" }, { field: "pe", op: "between", value: [20, 5] }]);
  assert.strictEqual(errors.length, 3);
  assert.deepStrictEqual(filters, [{ field: "pe", op: "between", value: [5, 20] }]);
});

test("URL form round-trips and the original query keys still work", () => {
  for (const f of [{ field: "pe", op: "max", value: 20 }, { field: "sector", op: "in", value: ["Technology", "Real Estate"] }, { field: "marketCap", op: "between", value: [300e6, null] }]) {
    const back = parseFilters([fromParam(toParam(f))]).filters[0];
    assert.deepStrictEqual(back, f);
  }
  assert.deepStrictEqual(fromLegacy({ marketCap: "small", sector: "Energy", peMax: "15" }), [
    { field: "marketCap", op: "between", value: [300e6, 2e9] }, { field: "sector", op: "in", value: ["Energy"] }, { field: "pe", op: "max", value: "15" }]);
});

test("fieldInfo says which fields the stored pull has and lists sector values with counts", async () => {
  const info = await fieldInfo();
  const by = Object.fromEntries(info.fields.map((f) => [f.key, f]));
  assert.strictEqual(by.pe.available, true);
  assert.strictEqual(by.rsi.available, false);
  assert.deepStrictEqual(info.values.sector, [{ value: "Financial", count: 2 }, { value: "Technology", count: 1 + 1 }]);
  assert.ok(!("derive" in by.upside));
});

test("every registry field has a label and group, and every Finviz column maps to a registry field", () => {
  for (const f of FIELDS) assert.ok(f.label && f.group, f.key);
  for (const key of new Set(Object.values(finviz.COLUMNS))) assert.ok(field(key), `Finviz column field ${key} is missing from lib/data/fields.js`);
});

test("Finviz headers match in long or short form", () => {
  const rows = finviz.normalize('"No.","Ticker","Return on Equity","Total Debt/Equity","Performance (YTD)","RSI (14)","Rel Volume"\n"1","ZZZ","12.5%","0.40","-3.20%","55.1","1.8"\n');
  assert.deepStrictEqual([rows[0].roe, rows[0].debtToEquity, rows[0].perfYtd, rows[0].rsi, rows[0].relVolume], [12.5, 0.4, -3.2, 55.1, 1.8]);
});

test("GET /api/data/screen: f params, the original keys, Held/Watching flags, and skipped filters", async () => {
  const express = require("express");
  const adb = require("../lib/db");
  require("../middleware/auth").requireSignedIn = (req, res, next) => { req.member = { id: 1, isAdmin: false }; next(); };
  delete require.cache[require.resolve("../routes/dataScreen")];
  const app = express().use("/api", require("../routes/dataScreen"));
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/data/screen`;
  try {
    delete process.env.FINVIZ_API_TOKEN;
    await adb.run("INSERT INTO positions (symbol, shares) VALUES ('AAA', 10)");
    await adb.run("INSERT INTO watchlist (symbol) VALUES ('BBB')");
    const a = await (await fetch(`${base}?f=${encodeURIComponent("sector:in:Financial")}&f=bogus:min:1&sort=pe`)).json();
    assert.deepStrictEqual(a.rows.map((r) => [r.symbol, r.held, r.watching]), [["AAA", true, false], ["BBB", false, true]]);
    assert.deepStrictEqual([a.matched, a.total, a.errors.length], [2, 4, 1]);
    const b = await (await fetch(`${base}?peMax=10&sector=Financial`)).json();
    assert.deepStrictEqual([b.rows.map((r) => r.symbol), b.filters.length], [["AAA"], 2]);
  } finally { server.close(); }
});
