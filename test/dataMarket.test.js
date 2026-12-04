require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const { overview } = require("../lib/data/market");

const rows = [
  { symbol: "AAA", sector: "Technology", marketCap: 300e9, changePct: 2, price: 10 },
  { symbol: "BBB", sector: "Technology", marketCap: 100e9, changePct: -2, price: 20 },
  { symbol: "CCC", sector: "Energy", marketCap: 50e9, changePct: 5, price: 30 },
  { symbol: "DDD", sector: "Energy", marketCap: 1e9, changePct: -9, price: 1 },
  { symbol: "EEE", sector: null, marketCap: null, changePct: null },
];

test("sectors are cap-weighted and ordered by size; breadth counts up and down", () => {
  const o = overview(rows);
  assert.deepStrictEqual(o.sectors.map((s) => s.sector), ["Technology", "Energy", "Other"]);
  assert.ok(Math.abs(o.sectors[0].changePct - 1) < 1e-9); // (2*300 + -2*100) / 400
  assert.deepStrictEqual([o.breadth.up, o.breadth.down, o.breadth.total], [2, 2, 5]);
  assert.strictEqual(o.sectors[2].changePct, null);
});

test("movers skip names under $2B and sort the right way", () => {
  const o = overview(rows, { movers: 2 });
  assert.deepStrictEqual(o.gainers.map((r) => r.symbol), ["CCC", "AAA"]);
  assert.deepStrictEqual(o.losers.map((r) => r.symbol), ["BBB", "AAA"]);
});

test("movers over a window compare the latest stored day with the last day on or before the window start", async () => {
  const adb = require("../lib/db");
  await require("../lib/db/bootstrap").bootstrap();
  await require("../lib/data/screen").snapshotRows();
  const row = (day, symbol, price, cap = 5e9) => adb.run("INSERT INTO screen_history (day, symbol, price, market_cap) VALUES (?, ?, ?, ?)", [day, symbol, price, cap]);
  for (const [d, a, b, c] of [["2026-11-20", 100, 50, 10], ["2026-11-27", 110, 40, 10], ["2026-12-04", 120, 60, 10]]) { await row(d, "UP", a); await row(d, "DN", b); await row(d, "TINY", c, 1e6); }
  const { moversOver } = require("../lib/data/market");
  const m = await moversOver("1w", { movers: 2 }); // base day 2026-11-27
  assert.deepStrictEqual([m.from, m.to], ["2026-11-27", "2026-12-04"]);
  assert.deepStrictEqual(m.gainers.map((r) => r.symbol), ["DN", "UP"]);   // DN 40 -> 60 = +50%, UP +9%
  assert.ok(Math.abs(m.gainers[0].changePct - 50) < 1e-6);
  assert.deepStrictEqual(m.losers.map((r) => r.symbol), ["UP", "DN"]);    // TINY is under $2B and skipped
  assert.strictEqual(await moversOver("3m"), null);                        // nothing stored that far back
  await assert.rejects(moversOver("9y"), /Range must be/);
});
