// Shared client formatters (public/shared.js): missing values never become numbers.
const test = require("node:test");
const assert = require("node:assert/strict");

const M = "−";
const bad = [null, undefined, NaN, Infinity, -Infinity];

test("shared formatters", async () => {
  const f = await import("../public/shared.js");
  for (const name of ["fmtUSD", "fmtPct", "fmtPctPts", "fmtNum", "fmtRatio", "fmtSignedRatio", "fmtX", "fmtMoneyCompact", "fmtCompact"]) {
    for (const v of bad) assert.equal(f[name](v), "—", `${name}(${v})`);
  }
  const table = [
    ["fmtUSD", [0], "$0.00"],
    ["fmtUSD", [1234.5], "$1,234.50"],
    ["fmtUSD", [-1234.5], `${M}$1,234.50`],
    ["fmtPct", [0], "0.00%"],
    ["fmtPct", [1.234], "+1.23%"],
    ["fmtPct", [-1.234], `${M}1.23%`],
    ["fmtPctPts", [12.34], "12.3%"],
    ["fmtPctPts", [-0.5], `${M}0.5%`],
    ["fmtRatio", [0.123], "12.3%"],
    ["fmtRatio", [-0.05], `${M}5.0%`],
    ["fmtRatio", [0], "0.0%"],
    ["fmtSignedRatio", [0.123], "+12.3%"],
    ["fmtSignedRatio", [-0.123], `${M}12.3%`],
    ["fmtSignedRatio", [0], "0.0%"],
    ["fmtMoneyCompact", [-2e9], `${M}$2.0B`],
    ["fmtMoneyCompact", [1.5e12], "$1.50T"],
    ["fmtMoneyCompact", [2.5e6], "$2.5M"],
    ["fmtMoneyCompact", [0], "$0"],
    ["fmtNum", [-1500], `${M}1,500`],
    ["fmtX", [-1.25], `${M}1.3×`],
  ];
  for (const [name, args, want] of table) assert.equal(f[name](...args), want, `${name}(${args})`);
  assert.ok(!f.fmtMoneyCompact(-2e9).includes("-"));
});

test("agent tools: unit-suffixed fields, no settings, as_of never now", () => {
  const t = require("../lib/agents/tools");
  const h = t.holdingsForAgent([{ symbol: "APO", shares: 10, avgCost: 5, totalCost: 50, price: 146, value: 1460, weight: 0.0091, gainPct: 1.5, updatedAt: "2026-12-08 06:03:42" }]);
  assert.deepEqual(Object.keys(h.holdings[0]).filter((k) => /weight|gain|value/i.test(k)), ["valueUsd", "weightPct", "gainSinceCostFrac"]);
  assert.ok(Math.abs(h.holdings[0].weightPct - 0.91) < 1e-9);
  const a = t.allocationForAgent({ nav: 100, cash: 20, cashPct: 20, settings: { aiMonthlyCapUsd: 5 }, positions: [{ symbol: "A", value: 1, weight: 0.9 }], sectors: [] });
  assert.ok(!("settings" in a));
  assert.equal(a.positions[0].weightPct, 0.9);
  assert.ok(!("weight" in a.positions[0]));
  assert.deepEqual(t.freshness({}), { as_of: null, as_of_note: "unknown", cached: false });
  assert.equal(t.freshness({}, "2026-12-08 06:03:42").as_of, "2026-12-08T06:03:42.000Z");
});
