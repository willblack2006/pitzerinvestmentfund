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
