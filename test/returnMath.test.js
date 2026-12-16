// PR 3 "return math": dividend sync from the ledger, paper split handling, total-return inputs,
// TWR beyond 2y, what-if/preview pricing, rebalance dividends, Sharpe spacing. Yahoo is stubbed
// before the modules load, so there is no network; the database is a temp file.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pif-ret-")), "r.db");
process.env.COLLECTORS = "off";

const adb = require("../lib/db");
const yahoo = require("../lib/sources/yahoo");

// ---- 1. dividend sync (C4) ----
test("syncDividends uses shares held on the ex-date and includes names sold since", async () => {
  yahoo.getDividendEvents = async () => [{ exDate: "2026-11-02", amount: 1 }];
  yahoo.getQuoteSummary = async () => ({});
  const D = require("../lib/dividends");
  await adb.run("DELETE FROM positions");
  await adb.run("DELETE FROM dividends");
  await adb.run("DELETE FROM transactions");
  // AAA: 10 sh on the ex-date, 90 more bought after, 100 today. BBB: 20 sh on the ex-date, sold after.
  await adb.run("INSERT INTO positions (symbol, shares) VALUES ('AAA', 100)");
  await adb.run("INSERT INTO transactions (date, type, symbol, shares, price, amount) VALUES ('2026-10-20', 'buy', 'BBB', 20, 50, 0)");
  await adb.run("INSERT INTO transactions (date, type, symbol, shares, price, amount) VALUES ('2026-11-10', 'buy', 'AAA', 90, 10, 0)");
  await adb.run("INSERT INTO transactions (date, type, symbol, shares, price, amount) VALUES ('2026-11-12', 'sell', 'BBB', 20, 55, 0)");
  const r = await D.syncDividends("2026-12-01");
  const rows = await adb.many("SELECT symbol, shares, amount FROM dividends ORDER BY symbol");
  assert.deepEqual(rows.map((x) => ({ ...x })), [{ symbol: "AAA", shares: 10, amount: 10 }, { symbol: "BBB", shares: 20, amount: 20 }]);
  assert.equal(r.added, 2);
  // Re-running adds nothing (ON CONFLICT dedupe + logged set).
  assert.equal((await D.syncDividends("2026-12-01")).added, 0);
});

test("sharesOnExDate: trades on the ex-date itself don't earn the dividend", () => {
  const { sharesOnExDate } = require("../lib/dividends");
  assert.equal(sharesOnExDate({ current: 50, trades: [{ date: "2026-11-02", type: "buy", shares: 50 }], exDate: "2026-11-02" }), 0);
  assert.equal(sharesOnExDate({ current: 0, trades: [{ date: "2026-11-02", type: "sell", shares: 30 }], exDate: "2026-11-02" }), 30);
  assert.equal(sharesOnExDate({ current: 0, trades: [{ date: "2026-11-01", type: "sell", shares: 30 }], exDate: "2026-11-02" }), 0);
});

// ---- 3/4. total-return inputs for return consumers (C1) and TWR beyond 2y (H5) ----
// Routes run in-process on an express app with getChart stubbed: AAA's plain close is flat at
// 100 while its adjusted close climbs 90 -> 100 (dividends), so a raw-close consumer reports ~0%
// and a total-return consumer ~+11%. BBB is missing one adjClose mid-series: whole-series fallback.
const DAYMS = 864e5;
const { marketDate } = require("../lib/metrics");
const weekdays = (n) => {
  const out = [];
  for (let t = Date.now() - DAYMS; out.length < n; t -= DAYMS) { const d = new Date(t); if (d.getUTCDay() % 6 !== 0) out.unshift(marketDate(d)); }
  return [...new Set(out)];
};
const chartCalls = [];
function stubCharts() {
  yahoo.getChart = async (sym, range = "1y") => {
    chartCalls.push({ sym, range });
    const n = { "6mo": 125, "1y": 250, "2y": 500, "5y": 1250, "10y": 2500, max: 4000 }[range] || 250;
    const days = weekdays(n);
    return days.map((date, i) => {
      const f = i / (days.length - 1);
      if (sym === "AAA") return { date, close: 100, adjClose: 90 + 10 * f };
      if (sym === "BBB") return { date, close: 50 + 5 * f, adjClose: i === Math.floor(days.length / 2) ? null : 45 + 10 * f };
      return { date, close: 400 * (1 + 0.1 * f), adjClose: 400 * (1 + 0.1 * f) }; // SPY and friends
    });
  };
  yahoo.getQuotes = async (syms) => Object.fromEntries(syms.map((s) => [s, { price: s === "AAA" ? 100 : s === "BBB" ? 55 : 440, time: new Date().toISOString() }]));
  require("../lib/sources/fred").getRiskFree = async () => ({ observations: [], latest: 0.04, source: "fred" });
}
async function appGet(router, url) {
  const express = require("express");
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  const srv = app.listen(0);
  try {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}${url}`);
    return { status: r.status, body: await r.json() };
  } finally { srv.close(); }
}

test("toTotalReturn falls back for the whole series when any adjClose is missing", () => {
  const { toTotalReturn } = require("../lib/prices");
  const ok = toTotalReturn([{ date: "a", close: 10, adjClose: 9 }, { date: "b", close: 10, adjClose: 10 }]);
  assert.equal(ok.basis, "tr");
  assert.deepEqual(ok.bars.map((b) => b.close), [9, 10]);
  const gap = toTotalReturn([{ date: "a", close: 10, adjClose: 9 }, { date: "b", close: 10, adjClose: null }, { date: "c", close: 11, adjClose: 11 }]);
  assert.equal(gap.basis, "raw");
  assert.deepEqual(gap.bars.map((b) => b.close), [10, 10, 11]);
  // Only the latest bar missing: it equals its close, still total return.
  assert.equal(toTotalReturn([{ date: "a", close: 10, adjClose: 9 }, { date: "b", close: 10, adjClose: null }]).basis, "tr");
});

test("Performance holdings, contributions and risk use total return, and flag a raw fallback", async () => {
  stubCharts();
  await adb.run("DELETE FROM positions");
  await adb.run("DELETE FROM nav_history");
  await adb.run("INSERT INTO positions (symbol, shares, lastPrice, totalCost, marketValue) VALUES ('AAA', 100, 100, 9000, 10000)");
  await require("../lib/settings").setSettings({ cash: 0 });
  const r = await appGet(require("../routes/portfolio"), "/api/portfolio/performance?benchmark=SPY");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const total = r.body.backtest.totalReturn;
  assert.ok(total > 0.09, `holdings return ${total} should include AAA's dividends (raw closes give 0)`);
  const aaa = r.body.contributions.find?.((c) => c.symbol === "AAA") || (r.body.contributions.rows || []).find((c) => c.symbol === "AAA");
  assert.ok(aaa.contribution > 0.09 || aaa.return > 0.09, JSON.stringify(aaa));
  assert.equal(r.body.basis.returns, "tr");

  await adb.run("INSERT INTO positions (symbol, shares, lastPrice, totalCost, marketValue) VALUES ('BBB', 10, 55, 500, 550)");
  const r2 = await appGet(require("../routes/portfolio"), "/api/portfolio/performance?benchmark=SPY&v=2");
  assert.equal(r2.body.basis.returns, "raw");
  assert.deepEqual(r2.body.basis.rawSymbols, ["BBB"]);
});

test("Cockpit fund side and Compare use total return", async () => {
  stubCharts();
  await adb.run("DELETE FROM positions WHERE symbol = 'BBB'");
  const c = await appGet(require("../routes/cockpit"), "/api/cockpit/contribution?period=1y&benchmark=SPY");
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.ok(c.body.fundReturn > 0.04, `cockpit fund return ${c.body.fundReturn} (2y series: the past year is about +5.5%; raw closes give 0)`);
  const cmp = await appGet(require("../routes/compare"), "/api/compare?symbols=AAA,SPY&frame=1Y");
  const a = cmp.body.series.find((x) => x.symbol === "AAA");
  assert.ok(a.change > 9, `compare change ${a.change}`);
  assert.equal(cmp.body.basis.AAA, "tr");
});

test("sizing volatility uses total return", async () => {
  // Plain closes jump 2:1 at a split; adjusted closes are smooth. Raw-close vol would be huge.
  const days = weekdays(250);
  const bars = days.map((date, i) => ({ date, close: i < 200 ? 200 : 100, adjClose: 100 * (1 + 0.0005 * i) }));
  const S = require("../lib/sizing");
  const r = await S.forSymbol("AAA", { conviction: 3, deps: { yahoo: { getChart: async () => bars }, portfolio: { currentValuation: async () => ({ v: { nav: 100000, cash: 10000, rows: [] }, settings: {} }) } } });
  assert.ok(Number.isFinite(r.volatilityPct) && r.volatilityPct < 5, `vol ${r.volatilityPct}`);
});

test("TWR beyond 2 years: benchmark fetched far enough back and anchored at its first bar", async () => {
  const { twr } = require("../lib/portfolio");
  const hist = [
    { date: "2023-01-03", totalValue: 100, netFlow: 0 },
    { date: "2023-06-01", totalValue: 110, netFlow: 0 },
    { date: "2024-06-03", totalValue: 121, netFlow: 0 },
    { date: "2026-06-01", totalValue: 133.1, netFlow: 0 },
  ];
  // Benchmark history starts after the first snapshot: the line starts at the next snapshot, level with the fund.
  const t = twr(hist, [{ date: "2023-05-01", close: 50 }, { date: "2024-06-03", close: 60 }, { date: "2026-06-01", close: 75 }]);
  assert.equal(t.series[0].bench, null);
  assert.equal(t.benchStart, "2023-06-01");
  assert.ok(Math.abs(t.series[1].bench - 110) < 1e-9);
  assert.ok(Math.abs(t.benchReturn - 0.5) < 1e-9);
  assert.ok(Math.abs(t.fundReturnSinceBenchStart - 0.21) < 1e-9);
  assert.ok(t.series.slice(1).every((p) => p.bench !== null));

  // Performance route asks for a range that reaches the first snapshot (3+ years back -> 5y).
  stubCharts();
  const first = marketDate(new Date(Date.now() - 3.2 * 365 * DAYMS));
  await adb.run("DELETE FROM nav_history");
  await adb.run("INSERT INTO nav_history (date, totalValue, cash, netFlow) VALUES (?, 1000, 0, 0)", [first]);
  await adb.run("INSERT INTO nav_history (date, totalValue, cash, netFlow) VALUES (?, 1200, 0, 0)", [marketDate(new Date(Date.now() - 3 * DAYMS))]);
  chartCalls.length = 0;
  const r = await appGet(require("../routes/portfolio"), "/api/portfolio/performance?benchmark=SPY&v=3");
  assert.ok(chartCalls.some((c) => c.sym === "SPY" && c.range === "5y"), JSON.stringify(chartCalls));
  assert.ok(Number.isFinite(r.body.ledger.twr.benchReturn), JSON.stringify(r.body.ledger.twr));
  assert.equal(r.body.ledger.twr.benchStart, first);
});

test("rangeCovering reaches back to the start date", () => {
  const { rangeCovering } = require("../lib/prices");
  const today = "2026-12-16";
  assert.equal(rangeCovering("2026-06-01", { today }), "1y");
  assert.equal(rangeCovering("2025-06-01", { today }), "2y");
  assert.equal(rangeCovering("2023-09-01", { today }), "5y");
  assert.equal(rangeCovering("2019-01-02", { today }), "10y");
  assert.equal(rangeCovering("2010-01-04", { today }), "max");
  assert.equal(rangeCovering("2026-06-01", { today, min: "5y" }), "5y");
  assert.equal(rangeCovering(null, { today }), "1y");
});

test("metrics registry: changes and volatility on total return, price levels on closes", async () => {
  const R = require("../lib/metrics/registry");
  const days = weekdays(100);
  const bars = days.map((date, i) => ({ date, close: 100, adjClose: 90 + (10 * i) / (days.length - 1) }));
  const loaders = R.createLoaders({ chart: async () => bars });
  const chg = await R.value("price.change63dPct", "AAA", { loaders });
  assert.ok(chg.value > 5, `63-day change ${chg.value} should include dividends`);
  const close = await R.value("price.close", "AAA", { loaders: R.createLoaders({ chart: async () => bars, quote: async () => null }) });
  assert.equal(close.value, 100);
});

// ---- 5. what-if and trade preview at off-market prices ----
test("what-if: cash at the trade price, shares at market, the gap reported as trade vs market", () => {
  const W = require("../lib/whatIf");
  const base = [{ symbol: "AAA", shares: 10, price: 60, value: 600, sector: "Tech" }];
  const r = W.simulate({ base, cash: 1000, settings: {}, priceOf: (s) => (s === "NEW" ? 60 : null),
    list: [{ symbol: "AAA", side: "buy", shares: 10, price: 50 }, { symbol: "NEW", side: "buy", shares: 5, price: 50 }, { symbol: "AAA", side: "sell", shares: 2, price: 70 }] });
  assert.equal(r.errors.length, 0);
  assert.equal(r.cash.after, 1000 - 500 - 250 + 140);
  assert.ok(Math.abs(r.tradeVsMarket - (100 + 50 + 20)) < 1e-9, String(r.tradeVsMarket));
  assert.ok(Math.abs(r.nav.change) < 1e-9, `no NAV made by trading: ${r.nav.change}`);
  assert.ok(Math.abs(r.nav.after - (r.nav.before + r.tradeVsMarket)) < 1e-9);
  // NEW is valued at its market price (60), not the trade price.
  const newW = r.holdings.find((h) => h.symbol === "NEW").weightAfter;
  assert.ok(Math.abs(newW - (300 / r.nav.after) * 100) < 1e-9);
});

test("trade preview values existing shares at market, not the trade price", async () => {
  const trades = require("../lib/trades");
  await adb.run("DELETE FROM positions");
  await adb.run("INSERT INTO positions (symbol, shares, lastPrice, avgCost, totalCost, marketValue) VALUES ('AAA', 100, 60, 40, 4000, 6000)");
  await require("../lib/settings").setSettings({ cash: 10000, maxPositionPct: 40 });
  const live = { AAA: { price: 60, date: marketDate(), time: new Date().toISOString() } };
  const p = await trades.previewTrade({ type: "buy", symbol: "AAA", shares: 10, price: 50, amount: 0, date: marketDate() }, { live, sectors: {} });
  assert.ok(Math.abs(p.nav.after - (110 * 60 + 9500)) < 1e-6, `nav after ${p.nav.after}`);
  assert.ok(Math.abs(p.weight.after - (6600 / 16100) * 100) < 1e-9, `weight ${p.weight.after}`);
  assert.equal(p.tradeVsMarket, 100);
  assert.ok(p.breaches.some((b) => b.rule === "Max position size"), "41% is over the 40% cap at market");
  await require("../lib/settings").setSettings({ maxPositionPct: null });
});

// ---- 7. reports Sharpe/vol by actual snapshot spacing ----
test("spacing: daily series annualize by 252, weekly by ~50; daily Sharpe unchanged", () => {
  const R = require("../lib/metrics/risk");
  assert.equal(R.weekdaysBetween("2026-12-04", "2026-12-07"), 1); // Fri -> Mon
  assert.equal(R.weekdaysBetween("2026-12-01", "2026-12-08"), 5);
  const daily = R.spacing(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07"]);
  assert.equal(daily.periodsPerYear, 252);
  assert.equal(daily.tradingDays, 4);
  assert.equal(R.spacing(["2026-11-03", "2026-11-10", "2026-11-17", "2026-11-24"]).periodsPerYear, 252 / 5);
  const rets = [0.01, -0.005, 0.002, 0.004, -0.001];
  assert.equal(R.sharpe(rets, { rf: 0.04 }).value, R.sharpe(rets, { rf: 0.04, gaps: [1, 1, 1, 1, 1], periodsPerYear: 252 }).value);
});

test("fund report: weekly snapshots are annualized weekly and days counts trading days", async () => {
  stubCharts();
  await adb.run("DELETE FROM positions");
  await adb.run("DELETE FROM nav_history");
  await adb.run("INSERT INTO settings (key, value) VALUES ('benchmark', 'SPY') ON CONFLICT (key) DO NOTHING"); // the PG suite's clone has no default settings rows
  const start = Date.parse("2026-05-04T12:00:00Z"); // a Monday
  let v = 100000;
  const dates = [];
  for (let k = 0; k < 30; k++) {
    const date = new Date(start + k * 7 * DAYMS).toISOString().slice(0, 10);
    if (k) v *= 1 + (k % 2 ? 0.02 : -0.01);
    dates.push(date);
    await adb.run("INSERT INTO nav_history (date, totalValue, cash, netFlow) VALUES (?, ?, 0, 0)", [date, v]);
  }
  const { fundReport } = require("../lib/reports");
  const r = await fundReport({ from: dates[1], to: dates.at(-1) });
  const p = r.performance;
  assert.equal(p.returns, 29);
  assert.equal(p.days, 29 * 5);
  assert.ok(Math.abs(p.periodsPerYear - 50.4) < 1e-9);
  const R = require("../lib/metrics/risk");
  const rets = [];
  for (let k = 1; k < 30; k++) rets.push(k % 2 ? 0.02 : -0.01);
  assert.ok(Math.abs(p.volatility - R.stdev(rets) * Math.sqrt(50.4)) < 1e-9, `vol ${p.volatility}`);
  assert.ok(p.sharpe < R.sharpe(rets, { rf: 0.04 }).value / 2, "weekly Sharpe is not inflated by √5");
});
