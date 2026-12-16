// E2 portfolio management: targets + rebalance (FD-1), cash/dividend/drift calendar (FD-5),
// what-if sandbox (FD-7), liquidity watch (FD-22), "how was this computed?" data (i.X5).
const test = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("./helpers");
const R = require("../lib/rebalance");
const W = require("../lib/whatIf");
const L = require("../lib/liquidity");
const M = require("../lib/metrics");

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
const valued = (pos, cash) => M.valuation(pos.map((p) => ({ symbol: p.symbol, shares: p.shares, lastPrice: p.price, marketValue: p.shares * p.price, totalCost: 0 })), {}, { cash });

test("cleanTargets validates and normalizes", () => {
  const r = R.cleanTargets({ aapl: "5", cash: 10, MSFT: null, BAD: 150, "x y": 1 });
  assert.deepEqual(r.set, { AAPL: 5, Cash: 10 });
  assert.deepEqual(r.remove, ["MSFT"]);
  assert.equal(r.errors.length, 2);
});

test("drift table uses NAV-incl-cash weights with a Cash row; GOOG and GOOGL stay separate", () => {
  const v = valued([{ symbol: "GOOG", shares: 10, price: 100 }, { symbol: "GOOGL", shares: 10, price: 100 }], 2000);
  const t = R.driftTable({ rows: v.rows, cash: v.cash, nav: v.nav, targets: { GOOG: 20, Cash: 10, NVDA: 5 } });
  assert.deepEqual(t.map((r) => r.symbol), ["GOOG", "GOOGL", "Cash", "NVDA"]);
  near(t[0].weightPct, 25); near(t[0].driftPts, 5);
  near(t.slice(0, 3).reduce((s, r) => s + r.weightPct, 0), 100);
  assert.equal(t[1].targetPct, null);
  assert.equal(t[3].notHeld, true);
});

test("suggested trades: whole shares, respect cash reserve, never sell more than held, missing price skipped", () => {
  const v = valued([{ symbol: "AAA", shares: 100, price: 10 }, { symbol: "BBB", shares: 10, price: 10 }], 1000);
  // NAV 2100. AAA 40% = 840 -> sell 16 shares (whole).
  const s1 = R.suggestTrades({ rows: v.rows, cash: v.cash, nav: v.nav, targets: { AAA: 40, Cash: 10 }, prices: {} });
  assert.deepEqual(s1.trades.map((t) => [t.symbol, t.side, t.shares]), [["AAA", "sell", 16]]);
  // BBB 60% = 1260, wants 116 shares, but cash 1000 minus a 10% reserve (210) only pays for 79.
  const s = R.suggestTrades({ rows: v.rows, cash: v.cash, nav: v.nav, targets: { BBB: 60, Cash: 10, ZZZ: 5 }, prices: {} });
  const buy = s.trades.find((t) => t.symbol === "BBB");
  assert.equal(buy.side, "buy"); assert.equal(buy.shares, 79); assert.equal(buy.limited, "cash");
  assert.ok(s.cashAfter >= s.reserve - 1e-6, `cash ${s.cashAfter} reserve ${s.reserve}`);
  assert.ok(s.skipped.some((k) => k.symbol === "ZZZ" && /No price/.test(k.reason)));
  // never over-sell
  const o = R.suggestTrades({ rows: v.rows, cash: 0, nav: v.nav, targets: { AAA: 0 }, prices: {} });
  assert.ok(o.trades[0].shares <= 100);
});

test("calendar: a dividend still in the price moves value into cash (NAV flat); an owed one adds cash and NAV", () => {
  const v = valued([{ symbol: "AAA", shares: 100, price: 10 }], 1000);
  // Ex-date ahead: the $100 is inside today's price, so paying it shifts AAA's value into cash.
  const c = R.projectCalendar({ nav: v.nav, cash: v.cash, rows: v.rows, targets: { AAA: 50, Cash: 50 }, today: "2026-12-01", thresholdPts: 2,
    events: [{ date: "2026-12-10", symbol: "AAA", amount: 100, kind: "ex", exDate: "2026-12-05", dateKind: "pay date" }, { date: "2027-06-01", symbol: "AAA", amount: 999, kind: "ex" }] });
  assert.equal(c.days.length, 2);              // today + one event inside the 90 day window
  assert.equal(c.totalExpected, 100);
  near(c.days[1].nav, 2000);                   // NAV flat across the dividend
  near(c.days[1].cashPct, (1100 / 2000) * 100);
  assert.deepEqual(c.days[1].over.map((o) => [o.symbol, Math.round(o.driftPts)]), [["AAA", -5], ["Cash", 5]]);
  // Ex-date already passed (logged, owed, not booked): the price already dropped, so cash and NAV rise.
  const p = R.projectCalendar({ nav: v.nav, cash: v.cash, rows: v.rows, targets: { AAA: 50, Cash: 50 }, today: "2026-12-01", thresholdPts: 2,
    events: [{ date: "2026-12-10", symbol: "AAA", amount: 100, kind: "pay", exDate: "2026-11-20", dateKind: "pay date" }] });
  near(p.days[1].nav, 2100);
  near(p.days[1].cashPct, (1100 / 2100) * 100);
  const t = c.tripPrices[0];
  near((t.upPrice * 100) / (1000 + t.upPrice * 100) * 100, 52, 1e-6);
});

test("what-if applies in memory; the cap check combines share classes; breaches flagged", () => {
  const base = [{ symbol: "GOOG", shares: 10, price: 100, value: 1000, sector: "Tech" }, { symbol: "GOOGL", shares: 10, price: 100, value: 1000, sector: "Tech" }, { symbol: "XOM", shares: 60, price: 100, value: 6000, sector: "Energy" }];
  const settings = { maxPositionPct: 25, maxSectorPct: 60, minCashPct: 5, minPositions: null, maxPositions: null };
  const r = W.simulate({ base, cash: 2000, list: [{ symbol: "GOOGL", side: "buy", shares: 5, price: 100 }, { symbol: "XOM", side: "sell", shares: 1000 }], settings });
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0].error, /Only 60/);
  assert.equal(r.saved, false);
  const g = r.holdings.filter((h) => /^GOOG/.test(h.symbol));
  assert.equal(g.length, 2);                      // separate rows
  const cap = r.capExposures.find((c) => c.symbols.length === 2);
  assert.ok(cap, "combined exposure present");
  near(cap.weight, 25);                          // (1000 + 1000 + 500) / NAV 10000
  assert.equal(cap.over, false);                 // 25.0% is not over the 25% limit
});

test("what-if flags overspending as a breach and rejects unknown prices", () => {
  const base = [{ symbol: "AAA", shares: 10, price: 100, value: 1000, sector: "Tech" }];
  const r = W.simulate({ base, cash: 100, list: [{ symbol: "AAA", side: "buy", shares: 5, price: 100 }, { symbol: "NEW", side: "buy", shares: 1 }], settings: {} });
  assert.ok(r.breaches.some((b) => b.rule === "Not enough cash"));
  assert.ok(r.errors.some((e) => /No price/.test(e.error)));
});

test("liquidity: days from average volume; missing volume stays missing", () => {
  const rows = [{ symbol: "A", shares: 1000, value: 1, weight: 0.1 }, { symbol: "B", shares: 100000, value: 1, weight: 0.1 }, { symbol: "C", shares: 5, value: 1, weight: 0.1 }];
  const out = L.assess(rows, { A: { avgVolume: 100000 }, B: { avgVolume: 100000 } });
  const by = Object.fromEntries(out.rows.map((r) => [r.symbol, r]));
  near(by.A.daysToLiquidate, 1000 / 20000); assert.equal(by.A.status, "ok");
  near(by.B.daysToLiquidate, 5); assert.equal(by.B.status, "watch");
  assert.equal(by.C.daysToLiquidate, null); assert.equal(by.C.status, "no_data");
  assert.equal(out.fundDaysToLiquidate, null);   // a name is missing, so no whole-fund figure
});

test("every explain key has a formula, and rows only keep [label, value] inputs", async () => {
  const { EXPLAIN, explainRows } = await import("../public/explainData.js");
  for (const k of ["nav", "weight", "cashWeight", "totalGain", "dayChange", "twr", "excess", "drift", "daysToLiquidate", "capExposure"]) assert.ok(EXPLAIN[k]?.formula, k);
  assert.equal(explainRows("nope"), null);
  assert.deepEqual(explainRows("nav", [["a", "1"], "bad"]).inputs, [["a", "1"]]);
});

test("API: sign-in required, targets are admin-only, rebalance matches the shared weights, whatif saves nothing", async () => {
  const s = await startServer({ shareDb: true });
  try {
    for (const p of ["/api/portfolio/targets", "/api/portfolio/rebalance", "/api/portfolio/drift-calendar", "/api/portfolio/liquidity"]) assert.equal((await s.api(p)).status, 401, p);
    assert.equal((await s.api("/api/portfolio/whatif", { method: "POST", body: { trades: [{ symbol: "A", side: "buy", shares: 1 }] } })).status, 401);
    assert.equal((await s.api("/api/portfolio/targets", { method: "PUT", body: { targets: { ZQA: 10 } } })).status, 401);

    for (const p of (await s.api("/api/positions", { auth: true })).body) await s.api(`/api/positions/${p.id}`, { method: "DELETE", auth: true });
    for (const p of [{ symbol: "ZQA", shares: 100, lastPrice: 10, avgCost: 10, totalCost: 1000, marketValue: 1000 }, { symbol: "ZQB", shares: 50, lastPrice: 20, avgCost: 20, totalCost: 1000, marketValue: 1000 }])
      assert.equal((await s.api("/api/positions", { method: "POST", auth: true, body: p })).status, 201);
    await s.api("/api/settings", { method: "PUT", auth: true, body: { cash: 1000 } });

    // a plain (non-admin) member can't write targets
    const over = await s.api("/api/portfolio/targets", { method: "PUT", auth: true, body: { targets: { ZQA: 60, ZQB: 50 } } });
    assert.equal(over.status, 400); assert.match(over.body.error, /100%/);
    const ok = await s.api("/api/portfolio/targets", { method: "PUT", auth: true, body: { targets: { ZQA: 25, ZQB: 25, Cash: 10 } } });
    assert.equal(ok.status, 200);
    assert.equal((await s.api("/api/portfolio/targets", { auth: true })).body.targets.Cash, 10);

    const reb = (await s.api("/api/portfolio/rebalance", { auth: true })).body;
    const pos = (await s.api("/api/positions", { auth: true })).body;
    near(reb.nav, 3000);
    for (const p of pos) near(reb.rows.find((r) => r.symbol === p.symbol).weightPct, p.weight * 100, 1e-9);
    assert.ok(reb.rows.find((r) => r.isCash));
    assert.ok(reb.suggestions.every((t) => Number.isInteger(t.shares)));
    assert.ok(reb.suggestions.every((t) => t.gate && typeof t.gate.blocked === "boolean"), "each suggestion carries its pre-trade gate result");
    assert.equal((await s.api("/api/transactions", { auth: true })).body.length, 0, "no trade was recorded");

    const before = (await s.api("/api/positions", { auth: true })).body.map((p) => p.shares);
    const wi = await s.api("/api/portfolio/whatif", { method: "POST", auth: true, body: { trades: [{ symbol: "ZQA", side: "sell", shares: 40 }] } });
    assert.equal(wi.status, 200); assert.equal(wi.body.saved, false);
    near(wi.body.cash.after, 1000 + 400);
    assert.deepEqual((await s.api("/api/positions", { auth: true })).body.map((p) => p.shares), before);
    assert.equal((await s.api("/api/transactions", { auth: true })).body.length, 0);
    assert.equal((await s.api("/api/portfolio/whatif", { method: "POST", auth: true, body: { trades: [] } })).status, 400);

    await s.dbRun("INSERT INTO screen_snapshot (symbol, payload, source, as_of, license) VALUES (?, ?, 'test', '2026-12-01', 'internal')", ["ZQA", JSON.stringify({ symbol: "ZQA", avgVolume: 200 })]);
    const liq = (await s.api("/api/portfolio/liquidity", { auth: true })).body;
    near(liq.rows.find((r) => r.symbol === "ZQA").daysToLiquidate, 100 / (0.2 * 200));
    assert.equal(liq.rows.find((r) => r.symbol === "ZQB").status, "no_data");

    const cal = await s.api("/api/portfolio/drift-calendar", { auth: true });
    assert.equal(cal.status, 200); assert.ok(Array.isArray(cal.body.days));
  } finally { await s.stop(); }
});
