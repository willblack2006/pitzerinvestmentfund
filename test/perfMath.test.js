// PR-05 performance and attribution math (D3, B-01 … B-14). Pure functions plus the FRED
// risk-free loader with an injected fetch and store: no network, no database.
const test = require("node:test");
const assert = require("node:assert");

const R = require("../lib/metrics/risk");
const A = require("../lib/attribution");
const analytics = require("../lib/analytics");
const { didHitTarget } = require("../lib/calibration");
const { isoMinusMonths, isoPlusMonths, periodStartDates } = require("../lib/periods");
const { monthEndCloses, backtestMomentum } = require("../lib/backtest");
const { portfolioRisk } = require("../lib/portfolioRisk");
const fred = require("../lib/sources/fred");
const { totalReturn } = require("../lib/sources/yahoo");

const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} ≉ ${b}`);

// Trading-day dates (weekdays) from a start date.
function weekdays(n, start = "2025-01-02") {
  const out = [];
  const d = new Date(`${start}T12:00:00Z`);
  while (out.length < n) {
    if (d.getUTCDay() % 6 !== 0) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}
const series = (dates, f) => dates.map((date, i) => ({ date, close: f(i) }));

test("D3/B-04: one Sharpe: mean daily excess over rf / sample stdev × √252", () => {
  const rets = [0.01, -0.005, 0.002, 0.007, -0.003, 0.004];
  const rf = 0.0504; // 5.04% a year = 0.0002 a day
  const ex = rets.map((r) => r - rf / 252);
  const m = ex.reduce((s, x) => s + x, 0) / ex.length;
  const sd = Math.sqrt(ex.reduce((s, x) => s + (x - m) ** 2, 0) / (ex.length - 1));
  const sh = R.sharpe(rets, { rf });
  close(sh.value, (m / sd) * Math.sqrt(252));
  close(sh.rf, rf);
  assert.equal(sh.rfSource, "fixed");
  // No rate: the 4% fallback, flagged.
  const fb = R.sharpe(rets);
  assert.equal(fb.rfSource, "fallback");
  close(fb.rf, 0.04);
  // Too few returns / no variance: null value, rate still reported.
  assert.equal(R.sharpe([0.01]).value, null);
  assert.equal(R.sharpe([0.01, 0.01, 0.01]).value, null);
});

test("D3: per-date risk-free rate, carried forward over gaps", () => {
  const rf = { observations: [{ date: "2025-01-02", rate: 0.04 }, { date: "2025-01-06", rate: 0.05 }], latest: 0.05, source: "fred" };
  close(R.rfOn(rf, "2025-01-01"), 0.04); // before the first: the first
  close(R.rfOn(rf, "2025-01-04"), 0.04); // weekend: carried forward
  close(R.rfOn(rf, "2025-01-06"), 0.05);
  close(R.rfOn(rf, "2025-02-01"), 0.05);
  const sh = R.sharpe([0.01, 0.0, 0.02], { dates: ["2025-01-03", "2025-01-06", "2025-01-07"], rf });
  close(sh.rf, (0.04 + 0.05 + 0.05) / 3);
  assert.equal(sh.rfSource, "fred");
});

test("D3: FRED DTB3 loader: live, then last cached copy, then a flagged 4% fallback", async () => {
  const mem = new Map();
  const store = { get: async (k) => (mem.has(k) ? mem.get(k) : null), set: async (k, v) => { mem.set(k, v); } };
  const json = { observations: [{ date: "2025-01-03", value: "4.30" }, { date: "2025-01-02", value: "4.32" }, { date: "2025-01-06", value: "." }] };
  let calls = 0;
  const ok = async () => { calls++; return { ok: true, json: async () => json }; };
  const live = await fred.getRiskFree({ fetchImpl: ok, store, key: "k", memo: false });
  assert.equal(live.source, "fred");
  assert.deepEqual(live.observations.map((o) => o.date), ["2025-01-02", "2025-01-03"]); // sorted, "." dropped
  close(live.latest, 0.043);
  // FRED down and the fresh entry gone: the long-lived last-good copy is used.
  mem.delete("fred_rf_DTB3_v1");
  const down = async () => { throw new Error("offline"); };
  const cachedCopy = await fred.getRiskFree({ fetchImpl: down, store, key: "k", memo: false });
  assert.equal(cachedCopy.source, "cache");
  close(cachedCopy.latest, 0.043);
  // Nothing cached and no key: constant 4%, flagged.
  const empty = { get: async () => null, set: async () => {} };
  const fb = await fred.getRiskFree({ fetchImpl: ok, store: empty, key: "", memo: false });
  assert.equal(fb.source, "fallback");
  close(fb.latest, 0.04);
  assert.equal(calls, 1, "no key: no request");
  // The Sharpe carries the source through.
  assert.equal(R.sharpe([0.01, 0.02, -0.01], { rf: fb }).rfSource, "fallback");
});

test("B-03: annualization uses calendar years between first and last date (N − 1 returns)", () => {
  // Exactly 10% from 2024-01-02 to 2025-01-02 (366 days in a leap year).
  const dates = ["2024-01-02", "2025-01-02"];
  close(R.yearsBetween(dates), 366 / 365.25);
  // 253 prices are 252 returns; the old dates.length/252 understated a 10%-a-year series.
  const d = weekdays(253, "2024-01-02");
  const yrs = R.yearsBetween(d);
  close(yrs, (Date.parse(d.at(-1)) - Date.parse(d[0])) / (365.25 * 864e5));
  const asset = series(d, (i) => 100 * 1.1 ** (i / 252)), bench = series(d, (i) => 100 * (1 + 0.0003 * i + 0.002 * Math.sin(i)));
  const p = analytics.riskProfile(asset, bench, null, 0.04);
  close(p.totalReturn, 0.1, 1e-9);
  close(p.annualizedReturn, Math.pow(1.1, 1 / yrs) - 1, 1e-12);
  assert.ok(typeof p.sharpe === "object" && "value" in p.sharpe); // a smooth series has no variance: value null
  close(p.sharpe.rf, 0.04, 1e-12);
});

test("B-02: Brinson effects + explicit proxy residual add up to the active return", () => {
  const fund = { Tech: { weight: 0.5, return: 0.12 }, Health: { weight: 0.3, return: 0.01 }, Cash: { weight: 0.2, return: 0 } };
  // Benchmark weights given in percent-ish units that don't sum to 1: normalized.
  const bench = { Tech: { weight: 30, return: 0.1 }, Health: { weight: 30, return: 0.02 }, Energy: { weight: 40, return: -0.05 }, Cash: { weight: 0, return: 0 } };
  const fundTotal = 0.5 * 0.12 + 0.3 * 0.01;
  const benchTotal = 0.03; // the real benchmark (e.g. a blend) differs from the sector proxy
  const r = A.brinson(fund, bench, benchTotal, { fundTotal });
  const proxy = 0.3 * 0.1 + 0.3 * 0.02 + 0.4 * -0.05;
  close(r.proxyBenchReturn, proxy);
  close(r.total, fundTotal - proxy, 1e-12); // effects explain fund vs the proxy exactly
  close(r.active, fundTotal - benchTotal);
  close(r.residual, proxy - benchTotal, 1e-12);
  close(r.allocation + r.selection + r.interaction + r.residual, r.active, 1e-12);
  assert.equal(r.residualRow.sector, "Unexplained / proxy residual");
  close(r.rows.reduce((s, x) => s + x.benchWeight, 0), 1);
  // A benchmark sector without a proxy return earns the proxy total, so nothing leaks.
  const r2 = A.brinson(fund, { ...bench, Other: { weight: 10 } }, benchTotal, { fundTotal });
  close(r2.allocation + r2.selection + r2.interaction + r2.residual, r2.active, 1e-12);
});

test("B-06: contributions end on the series end date and add up to the fund return", () => {
  const d = weekdays(40);
  const hist = {
    AAA: series(d, (i) => 100 + i),
    BBB: series(d, (i) => 50 - i * 0.2),
    // STALE has an extra bar after the series' end date (the others stop a day earlier).
    STALE: [...series(d, (i) => 20 + i * 0.1), { date: "2099-01-01", close: 999 }],
  };
  const positions = [{ symbol: "AAA", shares: 10 }, { symbol: "BBB", shares: 20 }, { symbol: "STALE", shares: 5 }];
  const cash = 500;
  const { series: s } = A.holdingsValueSeries(positions, hist, cash);
  const startDate = s[0].date, endDate = s.at(-1).date;
  const rows = A.contributionsBetween(positions, hist, { startDate, endDate, startValue: s[0].close });
  assert.ok(rows.every((r) => r.endDate === endDate));
  close(rows.reduce((t, r) => t + r.contribution, 0), s.at(-1).close / s[0].close - 1, 1e-12);
});

test("B-01: the calibration window starts at the pitch date (a pre-pitch bar above target is not a hit)", () => {
  const s = [
    { date: "2024-01-10", close: 120 }, // before the pitch: above the 110 target
    { date: "2024-06-03", close: 100 },
    { date: "2024-09-02", close: 105 },
    { date: "2025-06-03", close: 104 },
    { date: "2025-07-01", close: 130 }, // after the horizon
  ];
  const call = { direction: "buy", basePrice: 110, series: s, horizonDate: "2025-06-03", pitchDate: "2024-06-03" };
  assert.equal(didHitTarget(call), false);
  assert.equal(didHitTarget({ ...call, pitchDate: null }), true, "without the lower bound the old bug returns");
  // Sells mirror it: a pre-pitch dip below the target doesn't count.
  assert.equal(didHitTarget({ direction: "sell", basePrice: 90, series: [{ date: "2024-01-01", close: 80 }, ...s.slice(1)], horizonDate: "2025-06-03", pitchDate: "2024-06-03" }), false);
  // Horizon on a weekend is still graded once later data exists (not pending forever).
  assert.equal(didHitTarget({ ...call, horizonDate: "2025-06-07" }), false);
  assert.equal(didHitTarget({ ...call, horizonDate: "2025-08-01" }), null, "not reached yet");
});

test("B-09: 'touch' vs 'at horizon' scoring", () => {
  const s = [{ date: "2024-06-03", close: 100 }, { date: "2024-09-02", close: 112 }, { date: "2025-06-03", close: 104 }];
  const call = { direction: "buy", basePrice: 110, series: s, horizonDate: "2025-06-03", pitchDate: "2024-06-03" };
  assert.equal(didHitTarget(call), true); // touched in September
  assert.equal(didHitTarget({ ...call, scoring: "horizon" }), false); // fell back by the horizon
  assert.equal(didHitTarget({ ...call, basePrice: 103, scoring: "horizon" }), true);
});

test("B-08/B-12: calendar months via the one shared module", () => {
  assert.equal(isoPlusMonths("2024-06-03", 12), "2025-06-03"); // not 360 days (2025-05-29)
  assert.equal(isoPlusMonths("2024-01-31", 1), "2024-02-29");
  assert.equal(isoMinusMonths("2024-03-31", 1), "2024-02-29");
  assert.equal(periodStartDates("2025-03-31")["1m"], "2025-02-28");
  assert.equal(A.periodStart("1m", "2025-03-31").date, "2025-02-28"); // attribution uses the same function
  assert.equal(A.isoMinusMonths, isoMinusMonths);
});

test("B-10: backtest drops the in-progress month, charges one leg on entry, renamed spread", () => {
  const s = [{ date: "2025-01-31", close: 1 }, { date: "2025-02-28", close: 2 }, { date: "2025-03-14", close: 3 }];
  assert.deepEqual(monthEndCloses(s, { asOf: "2025-03-14" }).map((p) => p.date), ["2025-01-31", "2025-02-28"]);
  assert.equal(monthEndCloses(s).length, 3);

  const months = [];
  for (let y = 2023; y <= 2025; y++) for (let m = 1; m <= 12; m++) months.push(`${y}-${String(m).padStart(2, "0")}-28`);
  const mk = (g) => months.map((date, i) => ({ date, close: 100 * g ** i }));
  const universe = { A: mk(1.03), B: mk(1.02), C: mk(1.0), D: mk(0.99), E: mk(0.98), F: mk(0.97) };
  const bench = mk(1.005);
  const full = backtestMomentum(universe, bench, { costBps: 20 });
  const cut = backtestMomentum(universe, bench, { costBps: 20, asOf: "2025-12-15" });
  assert.equal(cut.rows.at(-1).month < "2025-12", true, "the in-progress December is not a return month");
  assert.equal(full.rows.length - cut.rows.length, 1);
  assert.ok("topMinusBottomCumReturn" in cut.summary && !("longShortSpread" in cut.summary));
  assert.equal(cut.summary.costModel.perLegBps, 10);
  // Constant terciles: only the first month pays, one leg (10 bps).
  const r0 = cut.rows[0];
  close(r0.topValue, 100 * (1 + r0.topReturn - 0.001), 1e-9);
});

test("B-05/B-11: Risk page loss measures on the whole fund incl. cash, windows compounded", () => {
  const d = weekdays(160);
  const hist = {
    AAA: series(d, (i) => 100 * (1 + 0.02 * Math.sin(i / 3)) * (1 + 0.001 * i)),
    BBB: series(d, (i) => 50 * (1 + 0.03 * Math.cos(i / 5))),
  };
  const values = { AAA: 6000, BBB: 4000 };
  const r = portfolioRisk({ histories: hist, spy: hist.AAA, values, cash: 10000 });
  assert.equal(r.basis.key, "fund_incl_cash");
  close(r.fund.measuredPct, 1);
  assert.ok(r.loss.method.approximate);
  // worst5 compounds the fund's daily returns (half in cash).
  const ret = (h, i) => h[i].close / h[i - 1].close - 1;
  const fundRet = d.slice(1).map((_, k) => 0.5 * (0.6 * ret(hist.AAA, k + 1) + 0.4 * ret(hist.BBB, k + 1)));
  let worst = Infinity;
  for (let i = 4; i < fundRet.length; i++) worst = Math.min(worst, fundRet.slice(i - 4, i + 1).reduce((v, x) => v * (1 + x), 1) - 1);
  close(r.loss.worst5.ret, worst, 1e-12);
  close(r.loss.worst5.usd, worst * 20000, 1e-6);
  assert.ok(r.drawdown.max >= -1 && r.drawdown.max <= 0);
});

test("D3/B-07: total-return bars use the adjusted close, keep the price close", () => {
  const bars = [{ date: "2025-01-02", close: 100, adjClose: 98 }, { date: "2025-01-03", close: 101, adjClose: 101 }, { date: "2025-01-06", close: 102, adjClose: null }];
  const tr = totalReturn(bars);
  assert.deepEqual(tr.map((p) => p.close), [98, 101, 102]);
  assert.equal(tr[0].priceClose, 100);
});

test("B-04: rolling Sharpe is the shared function per window", () => {
  const d = weekdays(80);
  const f = series(d, (i) => 100 * (1 + 0.001 * i + 0.01 * Math.sin(i))), b = series(d, (i) => 100 * (1 + 0.0005 * i + 0.008 * Math.cos(i)));
  const roll = A.rollingWindows(f, b, [63], 0.05)[63];
  const rets = f.slice(1).map((p, i) => p.close / f[i].close - 1);
  close(roll.sharpe.at(-1), R.sharpe(rets.slice(-63), { rf: 0.05 }).value, 1e-12);
  close(roll.rf, 0.05);
  assert.equal(roll.rfSource, "fixed");
});
