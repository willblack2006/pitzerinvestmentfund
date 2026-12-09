// lib/metrics: the one place fund values, weights, gains, the day's move and market dates are
// computed (PR-03). Pure functions, no network.
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../lib/metrics");
const A = require("../lib/attribution");

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test("weights are of NAV incl. cash: GOOGL 23,282.40 of NAV 160,295.04 is 14.52%", () => {
  const positions = [
    { symbol: "GOOGL", shares: 80, lastPrice: 291.03, totalCost: 915.13 },
    { symbol: "REST", shares: 1, lastPrice: 103772.83, totalCost: 50000 },
  ];
  const v = M.valuation(positions, {}, { cash: 33239.81 });
  near(v.nav, 160295.04, 1e-6);
  const g = v.rows.find((r) => r.symbol === "GOOGL");
  near(g.value, 23282.4, 1e-6);
  assert.equal((g.weight * 100).toFixed(2), "14.52");
  near(v.rows.reduce((s, r) => s + r.weight, 0) + v.cashWeight, 1);
  // Gain from total cost, not from a rounded average cost.
  near(g.gainPct, 23282.4 / 915.13 - 1, 1e-9);
  near(g.avgCost, 915.13 / 80);
});

test("valuePositions: live quote first, else stored price, with source, asOf and stale flag", () => {
  const rows = M.valuePositions(
    [{ symbol: "A", shares: 10, lastPrice: 9, updatedAt: "2026-12-01 20:00:00" }, { symbol: "B", shares: 2, lastPrice: 0, marketValue: 50 }, { symbol: "C", shares: 1, lastPrice: 5 }],
    { A: { price: 10, previousClose: 8, time: "2026-12-08T21:00:00.000Z" } },
    { history: { C: [{ date: "2026-12-05", close: 6 }] } },
  );
  const [a, b, c] = rows;
  assert.deepEqual([a.price, a.value, a.priceSource, a.stale, a.asOf], [10, 100, "live", false, "2026-12-08T21:00:00.000Z"]);
  assert.equal(a.dayChange, 20);
  near(a.dayReturn, 0.25);
  assert.deepEqual([b.price, b.value, b.priceSource, b.stale, b.dayChange], [25, 50, "stored", true, null]);
  assert.deepEqual([c.price, c.priceSource, c.asOf], [6, "stored", "2026-12-05"]);
  assert.equal(M.gain(100, 0), null, "no cost basis: no gain, not 0");
});

test("share classes are combined for the cap without relying on names", () => {
  assert.equal(M.companyOf("GOOG"), "Alphabet");
  assert.equal(M.companyOf("brk.b"), "Berkshire Hathaway");
  assert.equal(M.companyOf("BRK-A"), "Berkshire Hathaway");
  assert.equal(M.companyOf("FOXA"), "Fox Corporation");
  assert.equal(M.companyOf("AAPL"), null);
  const rows = [
    { symbol: "GOOG", value: 6413.7, weight: 6413.7 / 160295.04, name: "" },
    { symbol: "GOOGL", value: 23282.4, weight: 23282.4 / 160295.04, name: "" },
    { symbol: "AAPL", value: 1000, weight: 1000 / 160295.04, name: "" },
  ];
  const groups = M.shareClassGroups(rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].label, "Alphabet (2 share classes)");
  assert.equal((groups[0].weight * 100).toFixed(2), "18.53");
  const exp = M.capExposures(rows);
  assert.deepEqual(exp.map((e) => e.label).sort(), ["AAPL", "Alphabet (2 share classes)"]);
  // Name fallback for pairs not in the static map.
  assert.equal(M.shareClassGroups([{ symbol: "X1", name: "Same Co", weight: 0.1 }, { symbol: "X2", name: "Same Co", weight: 0.1 }])[0].label, "Same Co (2 share classes)");
});

test("sector weights: unrounded sums plus the Cash row total exactly 1", () => {
  const nav = 3 * 33.33 + 0.01 + 900;
  const rows = [
    { symbol: "A", value: 33.33, sector: "Tech" }, { symbol: "B", value: 33.33, sector: "Tech" },
    { symbol: "C", value: 33.33, sector: "Health" }, { symbol: "D", value: 0.01, sector: "" },
  ];
  const sw = M.sectorWeights(rows, { nav, cash: 900, lookupFailed: 1 });
  near(sw.sectors.reduce((s, x) => s + x.weight, 0) + sw.cash.weight, 1, 1e-12);
  assert.equal(sw.cash.sector, "Cash");
  assert.equal(sw.sectors.find((x) => x.sector === "Unclassified").checkable, false);
  assert.equal(sw.sectorDataUnavailable, true);
  assert.equal(M.sectorWeights(rows, { nav, cash: 900 }).sectorDataUnavailable, false);
});

test("fundDay: change over yesterday's NAV incl. cash, with coverage", () => {
  const rows = M.valuePositions(
    [{ symbol: "A", shares: 10, lastPrice: 1 }, { symbol: "B", shares: 5, lastPrice: 100 }],
    { A: { price: 52, previousClose: 50 } },
  );
  const d = M.fundDay(rows, 480);
  assert.equal(d.change, 20);
  // NAV now = 520 + 500 + 480 = 1500; yesterday 1480.
  near(d.pctOfNAV, 20 / 1480);
  assert.deepEqual([d.covered, d.total], [1, 2]);
  assert.deepEqual(M.fundDay(M.valuePositions([{ symbol: "B", shares: 1, lastPrice: 1 }], {}), 0), { change: null, pctOfNAV: null, covered: 0, total: 1 });
});

test("fund period return is null (not 0) when any holding lacks prices, with coverage", () => {
  const h = [{ date: "2026-12-07", close: 10 }, { date: "2026-12-08", close: 11 }];
  const positions = [{ symbol: "A", shares: 10 }, { symbol: "B", shares: 10 }];
  const c = A.contribution({ positions, histories: { A: h }, cash: 100, from: "1d", values: { A: 110, B: 90 } });
  assert.equal(c.fundReturn, null);
  assert.deepEqual(c.missing, ["B"]);
  near(c.coverage, (110 + 100) / 300);
  const none = A.contribution({ positions, histories: {}, cash: 100, from: "1d" });
  assert.equal(none.fundReturn, null, "all missing used to read as 0%");
  const full = A.contribution({ positions: [positions[0]], histories: { A: h }, cash: 100, from: "1d" });
  near(full.fundReturn, 10 / 200);
  assert.equal(full.coverage, 1);
  assert.equal(A.contribution({ positions: [], histories: {}, cash: 100, from: "1d" }).fundReturn, null);
});

test("market dates are New York dates", () => {
  // 23:30 UTC in winter is 6:30 PM in New York: still the same market day.
  assert.equal(M.marketDate("2026-12-08T23:30:00Z"), "2026-12-08");
  assert.equal(M.marketDate(new Date("2026-12-09T04:59:00Z")), "2026-12-08");
  assert.equal(M.marketDate("2026-12-09T05:01:00Z"), "2026-12-09");
  // Summer (EDT, UTC-4).
  assert.equal(M.marketDate("2026-07-01T03:30:00Z"), "2026-06-30");
  assert.equal(M.marketDateDaysAgo(1, Date.parse("2026-12-09T15:00:00Z")), "2026-12-08");
  assert.equal(M.marketDate("nonsense"), null);
});
