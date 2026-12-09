// E1 Reporting (FD-29, FD-30, FD-31): auth, number consistency with the shared metrics, CSV, honest empty states.
const test = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("./helpers");
const { cell } = require("../lib/reports");

const POS = [
  { symbol: "ZQRA", shares: 10, lastPrice: 100, avgCost: 80, totalCost: 800, marketValue: 1000 },
  { symbol: "GOOG", shares: 2, lastPrice: 150, avgCost: 100, totalCost: 200, marketValue: 300 },
  { symbol: "GOOGL", shares: 3, lastPrice: 149, avgCost: 100, totalCost: 300, marketValue: 447 },
];

test("report endpoints require sign-in", async () => {
  const s = await startServer();
  try {
    for (const p of ["/api/reports/fund", "/api/reports/fund.csv", "/api/reports/position/AAPL", "/api/reports/pack"]) {
      const r = await s.api(p);
      assert.equal(r.status, 401, p);
    }
  } finally { await s.stop(); }
});

test("CSV cells neutralise spreadsheet formulas and quote commas", () => {
  assert.equal(cell("=SUM(A1)"), "'=SUM(A1)");
  assert.equal(cell("a,b"), '"a,b"');
  assert.equal(cell(-5), "-5");
  assert.equal(cell(null), "");
});

test("fund report matches the shared metrics; GOOG and GOOGL stay separate; cash is a row", async () => {
  const s = await startServer({ shareDb: true });
  try {
    await s.ensureAdmin();
    await s.dbRun("DELETE FROM positions");
    for (const p of POS) await s.dbRun("INSERT INTO positions (symbol, shares, lastPrice, avgCost, totalCost, marketValue) VALUES (?, ?, ?, ?, ?, ?)", [p.symbol, p.shares, p.lastPrice, p.avgCost, p.totalCost, p.marketValue]);
    await s.api("/api/settings", { method: "PUT", auth: true, body: { cash: 500 } });
    await s.dbRun("INSERT INTO transactions (date, type, symbol, shares, price, amount) VALUES (?, 'buy', 'ZQRA', 10, 80, 0)", ["2026-11-02"]);
    await s.dbRun("INSERT INTO pitches (symbol, title, status, thesis, createdAt) VALUES ('ZQRA', 'Test pitch', 'approved', 'Because.', '2026-11-01 10:00:00')");

    const sum = (await s.api("/api/positions/summary", { auth: true })).body;
    const r = (await s.api("/api/reports/fund?from=2026-10-01&to=2026-12-01", { auth: true })).body;
    assert.equal(r.period.from, "2026-10-01");
    assert.ok(Math.abs(r.holdings.nav - sum.nav) < 1e-6);
    const syms = r.holdings.rows.map((x) => x.symbol);
    assert.ok(syms.includes("GOOG") && syms.includes("GOOGL"));
    const total = r.holdings.rows.reduce((a, x) => a + x.weight, 0) + r.holdings.cash.weight;
    assert.ok(Math.abs(total - 1) < 1e-9);
    const z = sum.positions.find((p) => p.symbol === "ZQRA");
    assert.ok(Math.abs(r.holdings.rows.find((x) => x.symbol === "ZQRA").weight - z.weight) < 1e-9);
    // Honest empty state: no NAV snapshots, so no return, and it says why.
    assert.equal(r.performance.totalReturn, null);
    assert.ok(r.performance.missing.length >= 1);
    assert.equal(r.performance.sharpe, null);
    assert.equal(r.transactions.rows.length, 1);
    assert.equal(r.pitches.rows.length, 1);

    const csv = await s.api("/api/reports/fund.csv?from=2026-10-01&to=2026-12-01", { auth: true });
    assert.equal(csv.status, 200);
    assert.match(csv.text, /Holdings/);
    assert.match(csv.text, /GOOGL/);
    assert.match(csv.text, /^Pitzer Investment Fund report/);

    const bad = await s.api("/api/reports/fund?from=2026-12-01&to=2026-10-01", { auth: true });
    assert.equal(bad.status, 400);

    const one = (await s.api("/api/reports/position/ZQRA", { auth: true })).body;
    assert.ok(Math.abs(one.position.value - z.value) < 1e-9);
    assert.ok(Math.abs(one.position.weight - z.weight) < 1e-9);
    assert.equal(one.pitch.thesis, "Because.");
    const none = (await s.api("/api/reports/position/ZZNOPE", { auth: true })).body;
    assert.equal(none.position, null);
    assert.ok(none.missing.some((m) => /does not hold/.test(m)));

    const pack = (await s.api("/api/reports/pack?from=2026-10-01&to=2026-12-01", { auth: true })).body;
    assert.equal(pack.onePagers.length, 3);
    assert.equal(pack.trades.length, 1);
    assert.equal(pack.report.holdings.nav, r.holdings.nav);
  } finally { await s.stop(); }
});
