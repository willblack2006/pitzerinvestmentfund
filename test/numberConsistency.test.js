// Golden portfolio through the real server: one holding shows the same value and weight on
// /api/positions, /api/positions/summary, /api/portfolio/allocation and /api/cockpit, and the
// weights plus cash add up to 1 (PR-03, CH-01/CH-02/N-02/N-04). Made-up tickers, so with or
// without a network every price comes from the stored row.
const test = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("./helpers");

const GOLDEN = [
  { symbol: "ZQGLA", shares: 80, lastPrice: 291.03, avgCost: 11.44, totalCost: 915.13, marketValue: 23282.4 },
  { symbol: "ZQGLB", shares: 1, lastPrice: 103772.83, avgCost: 50000, totalCost: 50000, marketValue: 103772.83 },
];
const CASH = 33239.81;
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test("golden portfolio: same value and weight on every endpoint", async () => {
  const s = await startServer();
  try {
    for (const p of (await s.api("/api/positions", { auth: true })).body) {
      assert.equal((await s.api(`/api/positions/${p.id}`, { method: "DELETE", auth: true })).status, 204);
    }
    for (const p of GOLDEN) assert.equal((await s.api("/api/positions", { method: "POST", auth: true, body: p })).status, 201);
    assert.equal((await s.api("/api/settings", { method: "PUT", auth: true, body: { cash: CASH } })).status, 200);

    const list = (await s.api("/api/positions", { auth: true })).body;
    const sum = (await s.api("/api/positions/summary", { auth: true })).body;
    const alloc = (await s.api("/api/portfolio/allocation", { auth: true })).body;
    const cock = (await s.api("/api/cockpit", { auth: true })).body;

    const a = list.find((p) => p.symbol === "ZQGLA");
    near(a.value, 23282.4, 1e-6);
    assert.equal(a.priceSource, "stored");
    assert.equal(a.stale, true);
    assert.equal((a.weight * 100).toFixed(2), "14.52");
    near(sum.nav, 160295.04, 1e-6);
    near(alloc.total, sum.nav, 1e-9);
    near(cock.kpis.nav, sum.nav, 1e-9);

    const fromSum = sum.positions.find((p) => p.symbol === "ZQGLA");
    const fromAlloc = alloc.positions.find((p) => p.symbol === "ZQGLA");
    const fromCock = cock.holdings.find((p) => p.symbol === "ZQGLA");
    for (const x of [fromSum, fromAlloc, fromCock]) near(x.value, a.value, 1e-9);
    near(fromSum.weight, a.weight, 1e-12);
    near(fromCock.weight, a.weight, 1e-12);
    near(fromAlloc.weight / 100, a.weight, 1e-12); // allocation keeps percent units until PR-04

    // Weights plus cash sum to 1 (unrounded), on each endpoint.
    near(list.reduce((t, p) => t + p.weight, 0) + sum.cashWeight, 1, 1e-12);
    near(cock.holdings.reduce((t, p) => t + p.weight, 0) + cock.kpis.cashPct, 1, 1e-12);
    near((alloc.positions.reduce((t, p) => t + p.weight, 0) + alloc.cashPct) / 100, 1, 1e-12);
    near((alloc.sectors.reduce((t, x) => t + x.weight, 0) + alloc.cashSector.weight) / 100, 1, 1e-12);
    assert.equal(sum.cashRow.symbol, "Cash");
    near(sum.cashRow.weight, CASH / 160295.04, 1e-12);

    // Gain from total cost; fund period return is "no data", not 0%.
    near(fromCock.gainPct, 23282.4 / 915.13 - 1, 1e-9);
    assert.equal(cock.kpis.day.fund, null);
    assert.equal(cock.kpis.day.missing.length, 2);
    assert.equal(sum.maxPositionPct, null);

    // A cap from settings drives the breach check, on NAV weight.
    assert.equal((await s.api("/api/settings", { method: "PUT", auth: true, body: { maxPositionPct: 10 } })).status, 200);
    const capped = (await s.api("/api/portfolio/allocation", { auth: true })).body;
    assert.ok(capped.checks.some((c) => c.rule === "Max position size" && c.symbol === "ZQGLA" && /14\.5%/.test(c.detail)));
    assert.equal((await s.api("/api/positions/summary", { auth: true })).body.maxPositionPct, 10);
  } finally { await s.stop(); }
});
