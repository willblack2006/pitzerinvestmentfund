// Pure-logic tests: benchmark parsing, fundamentals scores, risk math, front-end escaping.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");

// Modules that import db.js need a throwaway database.
process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pif-unit-")), "unit.db");

const benchmarks = require("../lib/benchmarks");
const F = require("../lib/fundamentals");
const A = require("../lib/analytics");

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test("benchmarks: single tickers and blends parse and normalize", () => {
  assert.deepEqual(benchmarks.parse("spy"), [{ symbol: "SPY", weight: 1 }]);
  assert.equal(benchmarks.normalize(" spy:60, agg:40 "), "SPY:60,AGG:40");
  assert.equal(benchmarks.normalize("SPY:3,AGG:1"), "SPY:75,AGG:25");
  assert.equal(benchmarks.normalize("^GSPC"), "^GSPC");
  const p = benchmarks.parse("SPY:1,AGG:1,EFA:2");
  close(p.reduce((s, c) => s + c.weight, 0), 1);
});

test("benchmarks: invalid input is rejected with a readable error", () => {
  for (const bad of ["", "SPY:abc", "SPY:60,SPY:40", "SPY:0,AGG:100", "SPY$", "A:1,B:1,C:1,D:1,E:1,F:1,G:1", "<script>"]) {
    assert.throws(() => benchmarks.parse(bad), Error, `should reject ${JSON.stringify(bad)}`);
  }
});

test("benchmarks: labels and short names", () => {
  assert.equal(benchmarks.label("SPY"), "S&P 500");
  assert.equal(benchmarks.label("SPY:60,AGG:40"), "60/40 stocks/bonds (classic balanced)");
  assert.equal(benchmarks.label("SPY:70,EFA:30"), "70% S&P 500 + 30% MSCI EAFE (developed ex-US)");
  assert.equal(benchmarks.label("ZZZZ"), "ZZZZ");
  assert.equal(benchmarks.shortName("SPY:60,AGG:40"), "60/40 SPY/AGG");
  // Every preset must itself be valid and unique.
  const values = benchmarks.PRESETS.flatMap((g) => g.items.map(([v]) => v));
  assert.equal(new Set(values).size, values.length, "duplicate preset");
  for (const v of values) assert.equal(benchmarks.normalize(v), v, `preset ${v} not normalized`);
  assert.ok(values.length >= 60);
});

// Synthetic company: two fiscal years, clearly improving.
const fy = (end, val) => ({ end, val, form: "10-K" });
const facts = {
  companyName: "Test Co",
  revenue: [fy("2024-12-31", 1000), fy("2025-12-31", 1200)],
  costOfRevenue: [fy("2024-12-31", 600), fy("2025-12-31", 660)],
  operatingIncome: [fy("2024-12-31", 150), fy("2025-12-31", 240)],
  netIncome: [fy("2024-12-31", 100), fy("2025-12-31", 180)],
  operatingCashFlow: [fy("2024-12-31", 130), fy("2025-12-31", 230)],
  capex: [fy("2024-12-31", 30), fy("2025-12-31", 40)],
  totalAssets: [fy("2024-12-31", 2000), fy("2025-12-31", 2100)],
  totalLiabilities: [fy("2024-12-31", 1000), fy("2025-12-31", 950)],
  currentAssets: [fy("2024-12-31", 500), fy("2025-12-31", 650)],
  currentLiabilities: [fy("2024-12-31", 400), fy("2025-12-31", 380)],
  cash: [fy("2024-12-31", 100), fy("2025-12-31", 200)],
  longTermDebt: [fy("2024-12-31", 500), fy("2025-12-31", 450)],
  equity: [fy("2024-12-31", 1000), fy("2025-12-31", 1150)],
  retainedEarnings: [fy("2024-12-31", 300), fy("2025-12-31", 450)],
  receivables: [fy("2024-12-31", 100), fy("2025-12-31", 110)],
  ppe: [fy("2024-12-31", 800), fy("2025-12-31", 820)],
  sga: [fy("2024-12-31", 200), fy("2025-12-31", 220)],
  depreciation: [fy("2024-12-31", 50), fy("2025-12-31", 55)],
  dilutedShares: [fy("2024-12-31", 100), fy("2025-12-31", 98)],
  sharesOutstanding: [fy("2025-12-31", 97)],
};

test("fundamentals: margins, FCF and returns", () => {
  const a = F.analyze(facts, { marketCap: 5000 });
  const last = a.annual.at(-1);
  close(last.grossMargin, 540 / 1200);
  close(last.operatingMargin, 0.2);
  close(last.netMargin, 0.15);
  assert.equal(last.fcf, 190);
  close(last.roe, 180 / 1150);
  assert.equal(last.netDebt, 250);
  assert.ok(last.roic > 0 && last.roic < 1);
});

test("fundamentals: Piotroski counts each test correctly", () => {
  const p = F.analyze(facts).piotroski;
  assert.equal(p.outOf, 9);
  assert.equal(p.score, 9, JSON.stringify(p.tests.filter((t) => !t.pass)));
  assert.equal(p.verdict, "Strong");
});

test("fundamentals: Altman Z matches the published formula", () => {
  const z = F.analyze(facts, { marketCap: 5000 }).altman;
  const expected = 1.2 * (270 / 2100) + 1.4 * (450 / 2100) + 3.3 * (240 / 2100) + 0.6 * (5000 / 950) + 1.0 * (1200 / 2100);
  close(z.z, expected);
  assert.equal(z.zone, "Safe");
  assert.equal(F.analyze(facts).altman.zone, "Incomplete data", "no market cap -> incomplete");
});

test("fundamentals: Beneish M-score is finite and reports missing inputs", () => {
  const b = F.analyze(facts).beneish;
  assert.ok(Number.isFinite(b.m));
  assert.deepEqual(b.missing, []);
  const sparse = F.analyze({ ...facts, receivables: [], sga: [], depreciation: [] }).beneish;
  assert.ok(sparse.missing.includes("DSRI") && sparse.missing.includes("SGAI"));
});

test("fundamentals: no data and single-year data degrade gracefully", () => {
  assert.equal(F.analyze(null), null);
  const one = F.analyze({ ...facts, revenue: [fy("2025-12-31", 1)], netIncome: [fy("2025-12-31", 1)] });
  assert.equal(one.piotroski, null);
});

// Deterministic price paths.
const days = (n, f) => Array.from({ length: n }, (_, i) => ({ date: new Date(Date.UTC(2025, 0, 1) + i * 864e5).toISOString().slice(0, 10), close: f(i) }));

test("analytics: beta of a 2x-levered series is 2, correlation 1", () => {
  const bench = days(120, (i) => 100 * (1 + 0.01 * Math.sin(i / 3)) * (1 + i * 0.001));
  const r = A.returns(bench.map((p) => p.close));
  const lev = [{ date: bench[0].date, close: 100 }];
  r.forEach((x, i) => lev.push({ date: bench[i + 1].date, close: lev[i].close * (1 + 2 * x) }));
  const p = A.riskProfile(lev, bench);
  close(p.beta, 2, 1e-6);
  close(p.correlation, 1, 1e-6);
  assert.equal(p.series.asset[0], 100);
});

test("analytics: max drawdown and too-short series", () => {
  const dd = A.maxDrawdown([100, 120, 60, 90, 130]);
  close(dd.drawdown, -0.5);
  assert.equal(A.riskProfile(days(10, (i) => i + 1), days(10, (i) => i + 1)), null);
  assert.equal(A.sma([1, 2, 3], 5), null);
  close(A.sma([1, 2, 3, 4], 2), 3.5);
});

test("analytics: correlation matrix is symmetric with unit diagonal", () => {
  const a = days(60, (i) => 100 + Math.sin(i)), b = days(60, (i) => 100 + Math.cos(i)), c = days(60, (i) => 100 + i);
  assert.equal(A.correlationMatrix({}), null, "no price history at all (Yahoo down) is null, not a crash");
  const m = A.correlationMatrix({ A: a, B: b, C: c });
  for (let i = 0; i < 3; i++) {
    close(m.matrix[i][i], 1);
    for (let j = 0; j < 3; j++) close(m.matrix[i][j], m.matrix[j][i], 1e-12);
  }
});

test("front end: escaping and markdown rendering are injection-safe", async () => {
  const shared = await import("../public/shared.js");
  assert.equal(shared.esc(`<img src=x onerror="a">&'`), "&lt;img src=x onerror=&quot;a&quot;&gt;&amp;&#39;");
  assert.equal(shared.safeUrl("javascript:alert(1)"), "#");
  assert.equal(shared.safeUrl("https://sec.gov/a?b=1&c=2"), "https://sec.gov/a?b=1&amp;c=2");
  const html = shared.renderMarkdown("## Head\n**bold** <script>x</script>\n- item [link](javascript:1)");
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("<h4>Head</h4>") && html.includes("<strong>bold</strong>") && html.includes("<li>"));
  assert.ok(!/href=/.test(html));
  assert.ok(shared.signed(null).includes("—"));
  // Direction shows as a sign (true minus) plus colour, with a screen-reader word, not triangles.
  assert.ok(shared.signed(-1, "-1").includes("−1") && shared.signed(-1, "-1").includes("down"));
  assert.ok(shared.signed(2, "2%").includes("+2%"));
});

test("time-weighted return ignores deposits, even on days with no valuation", () => {
  const { twr } = require("../lib/portfolio");
  const history = [
    { date: "2026-01-01", totalValue: 1000, netFlow: 0 },
    { date: "2026-01-02", totalValue: 0, netFlow: 1000 }, // deposit recorded, no snapshot that day
    { date: "2026-01-03", totalValue: 2200, netFlow: 0 },  // +1000 deposit, +200 genuine gain
  ];
  const bench = [{ date: "2026-01-01", close: 50 }, { date: "2026-01-03", close: 55 }];
  const r = twr(history, bench);
  close(r.totalReturn, 0.2, 1e-9);
  close(r.benchReturn, 0.1, 1e-9);
  assert.equal(twr([{ date: "2026-01-01", totalValue: 5, netFlow: 0 }]), null);
});

test("insider signal: routine traders are ignored, opportunistic cluster buys score high", () => {
  const { classifyInsider, scoreInsiders } = require("../lib/insiderSignals");
  const t = (name, date, code, change, price = 20, share = 10000) => ({ name, transactionDate: date, transactionCode: code, change, transactionPrice: price, share, isDerivative: false });
  // Routine: sells every March for 3+ years.
  const routineHist = ["2022-03-10", "2023-03-09", "2024-03-12"].map((d) => t("Rita Routine", d, "S", -1000));
  assert.equal(classifyInsider(routineHist, "2025-03-11"), "routine");
  assert.equal(classifyInsider(routineHist, "2025-07-11"), "opportunistic");
  assert.equal(classifyInsider([t("New Nick", "2024-05-01", "P", 100)], "2025-05-01"), "new");

  const now = new Date("2025-06-30");
  const oppHist = (name) => ["2021-01-05", "2022-08-05", "2023-11-05"].map((d) => t(name, d, "S", -50));
  const rows = [
    ...routineHist, t("Rita Routine", "2025-06-10", "S", -5000), // routine month? no — June isn't her month, so it counts
    ...oppHist("Ann"), t("Ann", "2025-06-20", "P", 5000, 20, 15000),
    ...oppHist("Bob"), t("Bob", "2025-06-22", "P", 3000, 20, 9000),
    ...oppHist("Cy"), t("Cy", "2025-06-25", "P", 2000, 20, 4000),
  ];
  const r = scoreInsiders(rows, { now });
  assert.equal(r.cluster, 3);
  assert.ok(r.score >= 60, `expected strong buy, got ${r.score}`);
  assert.equal(r.label, "Strong insider buying");

  // The same buying spread out by a lone insider scores lower than the cluster.
  const solo = scoreInsiders([...oppHist("Ann"), t("Ann", "2025-06-20", "P", 5000, 20, 15000)], { now });
  assert.ok(solo.score < r.score && solo.cluster === 1);

  // Routine selling alone leaves the score neutral; non-routine selling pushes it negative.
  const routineOnly = scoreInsiders([...routineHist, t("Rita Routine", "2025-03-11", "S", -1000)], { now: new Date("2025-04-01") });
  assert.equal(routineOnly.score, 0);
  assert.equal(routineOnly.counts.routine, 1);
  const sellers = scoreInsiders(["Ann", "Bob", "Cy", "Dee"].flatMap((n) => [...oppHist(n), t(n, "2025-06-15", "S", -20000, 50)]), { now });
  assert.ok(sellers.score < 0, `expected negative, got ${sellers.score}`);

  // Derivative rows, grants and old trades don't count.
  const noise = scoreInsiders([{ ...t("Z", "2025-06-20", "P", 999), isDerivative: true }, t("Z", "2025-06-20", "A", 999), t("Z", "2024-01-01", "P", 999)], { now });
  assert.equal(noise.score, 0);
});

test("short-pressure score: crowded shorts (high days-to-cover, rising short interest) score high", () => {
  const { scoreShortPressure, finraTrendSlope } = require("../lib/shortPressure");

  const crowded = scoreShortPressure({ daysToCover: 9, shortPctFloat: 0.28, shortChangePct: 0.2 });
  assert.ok(crowded.score >= 70, `expected heavily crowded, got ${crowded.score}`);
  assert.equal(crowded.label, "Heavily crowded short");
  assert.ok(crowded.reasons.some((r) => /days to cover/.test(r)));
  assert.ok(crowded.reasons.some((r) => /rose/.test(r)));

  const clean = scoreShortPressure({ daysToCover: 0.5, shortPctFloat: 0.01, shortChangePct: -0.1 });
  assert.equal(clean.label, "Low short interest");
  assert.ok(clean.score < crowded.score);

  // Falling short interest should score lower than the same stats with rising short interest.
  const covering = scoreShortPressure({ daysToCover: 5, shortPctFloat: 0.15, shortChangePct: -0.3 });
  const building = scoreShortPressure({ daysToCover: 5, shortPctFloat: 0.15, shortChangePct: 0.3 });
  assert.ok(covering.score < building.score);

  // Missing inputs (no Yahoo short-interest data) degrade gracefully instead of throwing.
  const empty = scoreShortPressure({});
  assert.equal(empty.score, 0);
  assert.equal(empty.label, "Low short interest");

  // A clearly rising FINRA short-volume-ratio trend nudges the score up a little.
  const day = (ratio, i) => ({ date: `2026-01-${String(i + 1).padStart(2, "0")}`, ratio });
  const risingSeries = Array.from({ length: 20 }, (_, i) => day(0.1 + i * 0.02, i));
  assert.ok(finraTrendSlope(risingSeries) > 0);
  const withTrend = scoreShortPressure({ daysToCover: 2, shortPctFloat: 0.05, finraSeries: risingSeries });
  const withoutTrend = scoreShortPressure({ daysToCover: 2, shortPctFloat: 0.05 });
  assert.ok(withTrend.score > withoutTrend.score);
  assert.equal(finraTrendSlope([day(0.1, 0), day(0.1, 1)]), null); // too few points
});

test("red-flag scanner: tiers, reading filings, boilerplate filtered out", () => {
  const R = require("../lib/redFlags");
  const CAPTION = "Item 5.02. Departure of Directors or Certain Officers; Election of Directors; Appointment of Certain Officers; Compensatory Arrangements of Certain Officers.";
  const texts = {
    "https://sec.gov/a": "Item 4.01 Changes in Registrant's Certifying Accountant. On January 8, the Audit Committee dismissed Old LLP. During the two most recent fiscal years there were no disagreements with Old LLP on any matter. There were no reportable events. Item 9.01 Exhibits.",
    "https://sec.gov/b": `${CAPTION} On February 1, the Board appointed Jane Roe as a director. Item 9.01 Exhibits.`,
    "https://sec.gov/f": `${CAPTION} John Doe resigned as Chief Financial Officer, effective immediately. His resignation was not the result of any disagreement with the Company. Item 9.01.`,
    "https://sec.gov/g": `${CAPTION} Mary Major, Chief Executive Officer, informed the Board of her intention to retire at the end of the year as part of a planned succession. Item 9.01.`,
    // Audit-report and risk-factor boilerplate: not a finding.
    "https://sec.gov/e": "Our audit included assessing the risk that a material weakness exists. If we fail to maintain effective controls, it could result in a material weakness. These conditions could raise substantial doubt about our ability to continue as a going concern.",
    "https://sec.gov/h": "Management identified a material weakness in internal control related to revenue recognition. As a result, management concluded that our internal control over financial reporting was not effective as of December 31. These factors raise substantial doubt about the Company's ability to continue as a going concern.",
  };
  const filings = [
    { form: "8-K", filingDate: "2026-01-10", items: "4.01,9.01", url: "https://sec.gov/a" },
    { form: "8-K", filingDate: "2026-02-01", items: "5.02,9.01", url: "https://sec.gov/b" },
    { form: "8-K", filingDate: "2026-03-01", items: "2.02", url: "https://sec.gov/c" }, // earnings only
    { form: "NT 10-Q", filingDate: "2026-04-01", url: "https://sec.gov/d" },
    { form: "8-K", filingDate: "2026-05-01", items: "5.02", url: "https://sec.gov/f" },
    { form: "8-K", filingDate: "2026-06-01", items: "5.02", url: "https://sec.gov/g" },
  ];
  const hits = {
    goingConcern: [{ filedAt: "2026-04-15", form: "10-Q", url: "https://sec.gov/e" }],
    materialWeakness: [{ filedAt: "2026-04-15", form: "10-Q", url: "https://sec.gov/e" }],
  };
  const flags = R.scanRedFlags(filings, hits, texts);
  const by = (type, date) => flags.find((f) => f.type === type && (!date || f.date === date));
  assert.equal(by("auditor_change").severity, "watch", "dismissed with no disagreement");
  assert.equal(by("late_filing").severity, "high");
  assert.equal(by("departure", "2026-05-01").severity, "high", "CFO out effective immediately");
  assert.equal(by("officer_change", "2026-02-01").severity, "info", "new director");
  assert.equal(by("officer_change", "2026-06-01").severity, "info", "planned CEO retirement");
  assert.ok(!by("going_concern") && !by("material_weakness"), "boilerplate is not a finding");
  assert.ok(!flags.some((f) => f.url === "https://sec.gov/c"));
  assert.equal(flags[0].severity, "high", "most severe first");
  assert.match(by("departure").evidence, /resigned as Chief Financial Officer/);
  const st = R.summarize(flags);
  assert.equal(st.level, "concern");
  assert.equal(st.counts.info, 2);

  // A real going-concern doubt and a concluded material weakness.
  const bad = R.scanRedFlags([], { goingConcern: [{ filedAt: "2026-02-01", form: "10-K", url: "https://sec.gov/h" }], materialWeakness: [{ filedAt: "2026-02-01", form: "10-K", url: "https://sec.gov/h" }] }, texts);
  assert.equal(bad.find((f) => f.type === "going_concern").severity, "critical");
  assert.equal(bad.find((f) => f.type === "material_weakness").severity, "high");
  assert.ok(R.flagScore(bad) > R.flagScore(flags.filter((f) => f.severity === "info")));

  // Auditor change with a real disagreement; restatement; unread hits stay routine.
  assert.equal(R.classifyAuditorChange("Item 4.01. The former auditor resigned. There was a disagreement regarding revenue recognition that was not resolved.").severity, "critical");
  assert.equal(R.scanRedFlags([{ form: "8-K", filingDate: "2026-01-01", items: "4.02" }])[0].severity, "critical");
  assert.equal(R.scanRedFlags([], hits, {})[0].severity, "info");
  assert.deepEqual(R.scanRedFlags([], {}), []);
  assert.equal(R.summarize([]).level, "clean");
});

test("estimate revision score: breadth and drift combine, nearer periods weigh more", () => {
  const { scoreEstimateRevisions, driftPct, breadthScore } = require("../lib/estimateRevision");

  close(driftPct({ current: 1.1, d30: 1.0 }), 0.1, 1e-9);
  assert.equal(driftPct({ current: 1.0, d30: 0, d90: 0.5 }), 1.0);
  assert.equal(driftPct(null), null);
  assert.equal(breadthScore({ up30: 8, down30: 2 }), 0.6);
  assert.equal(breadthScore(null), null);

  const rising = scoreEstimateRevisions([
    { period: "0q", epsTrend: { current: 1.3, d30: 1.0, d90: 0.95 }, revisions: { up30: 10, down30: 0 } },
    { period: "0y", epsTrend: { current: 5.5, d30: 4.0, d90: 3.9 }, revisions: { up30: 9, down30: 1 } },
    { period: "+1y", epsTrend: { current: 6.6, d30: 5.0 }, revisions: { up30: 10, down30: 0 } },
  ]);
  assert.ok(rising.score >= 40, `expected rising estimates, got ${rising.score}`);
  assert.equal(rising.label, "Estimates rising");
  assert.ok(rising.reasons.some((r) => /0q/i.test(r) === false)); // uses plain-language labels, not raw period codes
  assert.ok(rising.reasons.some((r) => /This quarter/.test(r)));

  const falling = scoreEstimateRevisions([{ period: "0q", epsTrend: { current: 0.8, d30: 1.0 }, revisions: { up30: 1, down30: 9 } }]);
  assert.ok(falling.score < 0);
  assert.equal(falling.label, "Estimates falling");

  const flat = scoreEstimateRevisions([{ period: "+1q", epsTrend: { current: 1.0, d30: 1.0 }, revisions: { up30: 5, down30: 5 } }]);
  assert.equal(flat.score, 0);
  assert.equal(flat.label, "Estimates stable");

  assert.deepEqual(scoreEstimateRevisions([]), { score: 0, label: "Estimates stable", reasons: ["No meaningful estimate revisions recently."], byPeriod: [] });
  assert.deepEqual(scoreEstimateRevisions([{ period: "0q" }]).byPeriod, []); // no epsTrend/revisions data at all
});

test("factor scorecard: percentile ranks and tilt", () => {
  const { percentileRank, scoreFactors, aggregateTilt } = require("../lib/factors");

  assert.deepEqual(percentileRank([1, 2, 3]), [0, 50, 100]);
  assert.deepEqual(percentileRank([1, 1, 3]), [25, 25, 100]); // tied ranks share the average
  assert.deepEqual(percentileRank([5]), [50]); // a universe of one is neutral
  assert.deepEqual(percentileRank([null, 1, 2]), [null, 0, 100]);

  const rows = [
    { symbol: "CHEAP", earningsYield: 0.1, fcfYield: 0.08, bookYield: 0.5, momentum: -0.1, roe: 0.05, grossProfitability: 0.1, piotroskiRatio: 0.3, accruals: 0.02, volatility: 0.4, beta: 1.5, marketCap: 1e9 },
    { symbol: "MID", earningsYield: 0.05, fcfYield: 0.04, bookYield: 0.2, momentum: 0.1, roe: 0.15, grossProfitability: 0.2, piotroskiRatio: 0.6, accruals: 0, volatility: 0.25, beta: 1.0, marketCap: 10e9 },
    { symbol: "QUALITY", earningsYield: 0.02, fcfYield: 0.01, bookYield: 0.1, momentum: 0.3, roe: 0.3, grossProfitability: 0.4, piotroskiRatio: 0.9, accruals: -0.03, volatility: 0.15, beta: 0.7, marketCap: 100e9 },
  ];
  const scored = scoreFactors(rows);
  assert.equal(scored.find((r) => r.symbol === "CHEAP").value, 100); // highest yields = cheapest
  assert.equal(scored.find((r) => r.symbol === "QUALITY").value, 0);
  assert.equal(scored.find((r) => r.symbol === "QUALITY").quality, 100); // best ROE/profitability/Piotroski/low accruals
  assert.equal(scored.find((r) => r.symbol === "QUALITY").lowVol, 100); // lowest vol & beta
  assert.equal(scored.find((r) => r.symbol === "CHEAP").lowVol, 0);
  assert.equal(scored.find((r) => r.symbol === "QUALITY").momentum, 100);
  assert.equal(scored.find((r) => r.symbol === "QUALITY").size, 100);

  // Missing fields degrade to null rather than throwing.
  const partial = scoreFactors([{ symbol: "X" }, { symbol: "Y", momentum: 0.1 }]);
  assert.equal(partial[0].momentum, null);
  assert.equal(partial[1].momentum, 50); // the only finite value in its column ranks neutral

  const tilt = aggregateTilt(scored, { CHEAP: 1, MID: 1, QUALITY: 1 });
  assert.ok(Number.isFinite(tilt.value) && tilt.value > 0 && tilt.value < 100);
  const weighted = aggregateTilt(scored, { CHEAP: 0, MID: 0, QUALITY: 1 });
  assert.equal(weighted.quality, 100); // all weight on QUALITY
});

test("calibration: target hits, Brier score, buckets and group stats", () => {
  const { didHitTarget, brierScore, hitRate, calibrationBuckets, groupStats } = require("../lib/calibration");

  const series = [{ date: "2026-01-01", close: 10 }, { date: "2026-02-01", close: 11 }, { date: "2026-03-01", close: 13 }, { date: "2026-04-01", close: 9 }];
  assert.equal(didHitTarget({ direction: "buy", basePrice: 12, series, horizonDate: "2026-04-01" }), true); // hit 13 in March
  assert.equal(didHitTarget({ direction: "buy", basePrice: 20, series, horizonDate: "2026-04-01" }), false);
  assert.equal(didHitTarget({ direction: "sell", basePrice: 9.5, series, horizonDate: "2026-04-01" }), true); // price fell to 9
  assert.equal(didHitTarget({ direction: "buy", basePrice: 12, series, horizonDate: "2026-12-01" }), null); // horizon not reached yet
  assert.equal(didHitTarget({ direction: "buy", basePrice: null, series }), null);
  assert.equal(didHitTarget({ direction: "buy", basePrice: 12, series: [] }), null);

  const items = [{ p: 0.9, outcome: 1 }, { p: 0.9, outcome: 1 }, { p: 0.5, outcome: 0 }, { p: 0.5, outcome: 1 }];
  close(brierScore(items), ((0.1 ** 2) * 2 + 0.25 + 0.25) / 4, 1e-9);
  assert.equal(hitRate(items), 0.75);
  assert.equal(brierScore([]), null);

  const buckets = calibrationBuckets(items, 0.5);
  assert.equal(buckets.length, 1); // the [0, 0.5) bucket is empty, so only [0.5, 1.0] is reported
  const highBucket = buckets.find((b) => b.lo === 0.5);
  assert.equal(highBucket.n, 4);
  close(highBucket.actualHitRate, 0.75, 1e-9);

  const grouped = groupStats([{ p: 0.9, outcome: 1, analyst: "Ann" }, { p: 0.5, outcome: 0, analyst: "Ann" }, { p: 0.6, outcome: 1, analyst: "Bob" }], (x) => x.analyst);
  assert.equal(grouped.Ann.n, 2);
  assert.equal(grouped.Bob.hitRate, 1);
});

test("filing-diff: cosine similarity and paragraph-level diff", () => {
  const { tokenize, cosineSimilarity, diffParagraphs, compareFilingSections } = require("../lib/filingDiff");

  close(cosineSimilarity(tokenize("the cat sat on the mat"), tokenize("the cat sat on the mat")), 1, 1e-9);
  assert.equal(cosineSimilarity(tokenize("alpha beta"), tokenize("gamma delta")), 0);
  assert.equal(cosineSimilarity(tokenize(""), tokenize("x")), null);

  const para = (n) => `This is risk factor paragraph number ${n} describing something material at reasonable length for the test.`;
  const oldText = [para(1), para(2), para(3)].join("\n\n");
  const newText = [para(1), para(2).toUpperCase(), para(4)].join("\n\n"); // 2 reworded (case only, still matches normalized), 3 removed, 4 added
  const { added, removed } = diffParagraphs(oldText, newText);
  assert.equal(added.length, 1);
  assert.ok(added[0].includes("number 4"));
  assert.equal(removed.length, 1);
  assert.ok(removed[0].includes("number 3"));

  const identical = compareFilingSections(oldText, oldText);
  close(identical.similarity, 1, 1e-9);
  assert.equal(identical.changeSize, 0);

  const rewritten = compareFilingSections(oldText, "Completely different language about an entirely unrelated subject matter here for contrast.");
  assert.ok(rewritten.similarity < identical.similarity);
});

test("momentum backtest: rising names beat falling names, net of cost", () => {
  const { monthEndCloses, momentumAt, backtestMomentum } = require("../lib/backtest");

  const months = 24;
  const dates = Array.from({ length: months }, (_, i) => `2024-${String((i % 12) + 1).padStart(2, "0")}-01`.replace(/^2024-(\d{2})/, (_, m) => `${2023 + Math.floor(i / 12)}-${m}`));
  const series = (growth) => dates.map((date, i) => ({ date, close: 100 * growth ** i }));
  const universe = { UP1: series(1.04), UP2: series(1.03), DOWN1: series(0.97), DOWN2: series(0.96), FLAT: series(1.0) };
  const bench = series(1.005);

  const monthly = monthEndCloses(universe.UP1);
  assert.equal(monthly.length, months); // one point per calendar month, already month-end data
  assert.equal(momentumAt(monthly, 11), null); // needs a full 12 months of history first
  assert.ok(momentumAt(monthly, 12) > 0);

  const { rows, summary } = backtestMomentum(universe, bench, { costBps: 20 });
  assert.ok(rows.length > 0);
  assert.ok(summary.topTotalReturn > summary.bottomTotalReturn, "rising names should beat falling names");
  assert.ok(summary.topMinusBottomCumReturn > 0);
  assert.ok(rows.every((r) => r.topHoldings.includes("UP1") || r.topHoldings.includes("UP2")));
  assert.ok(rows.every((r) => r.bottomHoldings.includes("DOWN1") || r.bottomHoldings.includes("DOWN2")));

  // Higher trading costs should shrink (not flip the sign of) the spread.
  const cheap = backtestMomentum(universe, bench, { costBps: 0 }).summary;
  const expensive = backtestMomentum(universe, bench, { costBps: 500 }).summary;
  assert.ok(expensive.topTotalReturn < cheap.topTotalReturn);

  // Too few symbols in a month to form terciles meaningfully still doesn't throw.
  const tiny = backtestMomentum({ A: series(1.05), B: series(0.95) }, bench);
  assert.equal(tiny.rows.length, 0);
  assert.equal(tiny.summary, null);
});

test("execution helper: spread, impact estimate, limit price and warnings", () => {
  const { spreadStats, estimateImpactBps, suggestLimitPrice, sessionWarning, assessExecution } = require("../lib/execution");

  const s = spreadStats(9.98, 10.02);
  close(s.mid, 10, 1e-9);
  close(s.spreadPct, 0.004, 1e-9);
  assert.equal(spreadStats(10, 9), null); // crossed/bad quote
  assert.equal(spreadStats(null, 10), null);

  assert.ok(estimateImpactBps(0.004, 0.2) > estimateImpactBps(0.004, 0.01));
  assert.equal(estimateImpactBps(0, null), 0);

  const buyLimit = suggestLimitPrice("buy", 9.5, 10.5);
  assert.ok(buyLimit > 9.5 && buyLimit < 10.5);
  const sellLimit = suggestLimitPrice("sell", 9.5, 10.5);
  assert.ok(sellLimit < 10.5 && sellLimit > 9.5);
  assert.ok(buyLimit < sellLimit); // buy leans toward the bid, sell toward the ask

  assert.equal(sessionWarning(9 * 60), "Market is closed — this quote may be stale.");
  assert.ok(sessionWarning(9 * 60 + 35).includes("First 15 minutes"));
  assert.ok(sessionWarning(15 * 60 + 50).includes("Last 15 minutes"));
  assert.equal(sessionWarning(12 * 60), null);
  assert.equal(sessionWarning(null), null);

  const thin = assessExecution({ direction: "buy", bid: 9.5, ask: 10.5, avgDailyVolume: 50000, orderShares: 10000, etMinutes: 12 * 60 });
  assert.ok(thin.warnings.some((w) => /Thin name/.test(w)));
  assert.ok(thin.warnings.some((w) => /Wide spread/.test(w)));
  assert.ok(thin.warnings.some((w) => /average daily volume/.test(w)));
  assert.ok(thin.estimatedCostBps > 0);

  const clean = assessExecution({ direction: "buy", bid: 49.99, ask: 50.01, avgDailyVolume: 5_000_000, orderShares: 100, etMinutes: 12 * 60 });
  assert.equal(clean.warnings.length, 0);
});

test("crowding monitor: volume z-score, gap, news ratio and composite score", () => {
  const { volumeZScore, latestGapPct, newsAttentionRatio, scoreCrowding } = require("../lib/crowding");

  const quiet = Array.from({ length: 60 }, (_, i) => ({ date: `d${i}`, volume: 1_000_000 + (i % 2 === 0 ? 10_000 : -10_000), open: 10, close: 10 }));
  const spike = [...quiet, { date: "spike", volume: 5_000_000, open: 10.5, close: 11 }];
  assert.ok(volumeZScore(spike) > 2);
  assert.equal(volumeZScore(quiet.slice(0, 10)), null); // not enough history

  close(latestGapPct([{ close: 10 }, { open: 10.5, close: 11 }]), 0.05, 1e-9);
  assert.equal(latestGapPct([{ close: 10 }]), null);

  assert.equal(newsAttentionRatio(0, 3, 0, 11), 1); // no news at all = no spike
  assert.equal(newsAttentionRatio(5, 3, 0, 11), Infinity);
  close(newsAttentionRatio(6, 3, 2, 11), (6 / 3) / (2 / 11), 1e-9);
  assert.equal(newsAttentionRatio(1, 0, 1, 11), null);

  const spiky = scoreCrowding({ volumeZ: 3, gapPct: 0.08, newsRatio: 4 });
  assert.equal(spiky.label, "Attention spike");
  assert.equal(spiky.score, 100);
  assert.equal(spiky.reasons.length, 3);

  const normal = scoreCrowding({ volumeZ: 0.2, gapPct: 0.001, newsRatio: 1 });
  assert.equal(normal.label, "Normal");
  assert.equal(normal.score, 0);
});

test("13F best-ideas: portfolio weights, name matching and QoQ change", () => {
  const { computeWeights, topConviction, normalizeName, matchOverlaps, qoqChanges } = require("../lib/thirteenF");

  const holdings = [
    { nameOfIssuer: "APPLE INC", cusip: "037833100", value: 6000 },
    { nameOfIssuer: "MICROSOFT CORP", cusip: "594918104", value: 3000 },
    { nameOfIssuer: "SMALL CO", cusip: "999999999", value: 1000 },
  ];
  const weighted = computeWeights(holdings);
  close(weighted[0].weightPct, 0.6, 1e-9);
  assert.equal(weighted[0].cusip, "037833100"); // sorted largest first
  assert.equal(topConviction(holdings, 2).length, 2);

  assert.equal(normalizeName("Apple Inc."), normalizeName("APPLE INC"));
  assert.equal(normalizeName("Alphabet Inc. Class A"), normalizeName("ALPHABET INC CLASS A"));

  const universe = [{ symbol: "AAPL", name: "Apple Inc." }, { symbol: "MSFT", name: "Microsoft Corporation" }];
  const overlaps = matchOverlaps(holdings, universe);
  assert.equal(overlaps.length, 2);
  assert.ok(overlaps.find((h) => h.matchedSymbol === "AAPL"));
  assert.ok(overlaps.find((h) => h.matchedSymbol === "MSFT"));
  assert.ok(!overlaps.find((h) => h.nameOfIssuer === "SMALL CO"));

  const prior = [
    { nameOfIssuer: "APPLE INC", cusip: "037833100", value: 3000 },
    { nameOfIssuer: "MICROSOFT CORP", cusip: "594918104", value: 3000 },
  ];
  const changes = qoqChanges(holdings, prior);
  const apple = changes.find((h) => h.cusip === "037833100");
  assert.ok(apple.weightChangePct > 0, "Apple's weight within the book grew");
  const smallCo = changes.find((h) => h.cusip === "999999999");
  assert.equal(smallCo.isNew, true);
  assert.equal(smallCo.priorWeightPct, null);
});

test("13F manager search: keeps filers whose own name matches, one row per CIK", () => {
  const { parseManagerSearch } = require("../lib/thirteenF");
  const json = { aggregations: { entity_filter: { buckets: [
    { key: "BERKSHIRE HATHAWAY INC  (BRK-A, BRK-B)  (CIK 0001067983)", doc_count: 154 },
    { key: "COBBLESTONE CAPITAL ADVISORS LLC /NY/  (CIK 0001033505)", doc_count: 97 }, // holds BRK, not a match
    { key: "Berkshire Asset Management LLC/PA  (CIK 0000949012)", doc_count: 50 },
    { key: "Berkshire Partners (UK) Ltd  (CIK 0000000001)", doc_count: 2 },
    { key: "Berkshire Hathaway Inc.  (CIK 0001067983)", doc_count: 3 }, // same CIK, older name
  ] } } };
  const r = parseManagerSearch(json, "Berkshire");
  assert.deepEqual(r.map((m) => m.cik), ["0001067983", "0000949012", "0000000001"]);
  assert.equal(r[0].name, "BERKSHIRE HATHAWAY INC"); // tickers stripped, most-used name kept
  assert.equal(r[2].name, "Berkshire Partners (UK) Ltd"); // a parenthesis inside the name survives
  assert.deepEqual(parseManagerSearch(json, "berkshire asset").map((m) => m.cik), ["0000949012"]);
  assert.deepEqual(parseManagerSearch({}, "x"), []);
});

test("activist filings: cover-page parsing and alert building", () => {
  const { parseCoverPage, buildActivistAlerts } = require("../lib/activistFilings");

  const cover = `SCHEDULE 13D\n\nNAME OF REPORTING PERSONS\nIcahn Partners LP\n\n...\nPERCENT OF CLASS REPRESENTED BY AMOUNT IN ROW (11)\n9.8%\n`;
  const parsed = parseCoverPage(cover);
  assert.equal(parsed.reportingPerson, "Icahn Partners LP");
  assert.equal(parsed.stakePct, 9.8);
  assert.deepEqual(parseCoverPage("nothing useful here"), { reportingPerson: null, stakePct: null });

  const filings = [
    { form: "SC 13D", filingDate: "2026-02-01", accession: "a1", url: "u1" },
    { form: "10-K", filingDate: "2026-01-15", accession: "a2", url: "u2" },
    { form: "SC 13G/A", filingDate: "2026-03-01", accession: "a3", url: "u3" },
  ];
  const alerts = buildActivistAlerts(filings, { a1: { reportingPerson: "Icahn Partners LP", stakePct: 9.8 } });
  assert.equal(alerts.length, 2); // 10-K excluded
  assert.equal(alerts[0].accession, "a3"); // newest first
  assert.equal(alerts[0].isAmendment, true);
  assert.equal(alerts.find((a) => a.accession === "a1").reportingPerson, "Icahn Partners LP");
  assert.equal(alerts.find((a) => a.accession === "a3").reportingPerson, null); // no cover page data supplied for it
});

test("market calendar: opex dates, month ends, event merge and ICS export", () => {
  const { thirdFriday, monthlyOpexDates, quarterlyRebalanceDates, monthEnds, buildCalendarEvents, toICS } = require("../lib/calendar");

  assert.equal(thirdFriday(2026, 0), "2026-01-16"); // Jan 1 2026 is a Thursday
  assert.equal(thirdFriday(2026, 5), "2026-06-19");

  const opex = monthlyOpexDates(new Date("2026-01-01T00:00:00Z"), 3);
  assert.equal(opex.length, 3);
  assert.equal(opex[0].date, "2026-01-16");
  assert.equal(opex[0].quarterly, false);
  assert.equal(opex[2].quarterly, true); // March

  const rebal = quarterlyRebalanceDates(new Date("2026-02-01T00:00:00Z"), 1);
  assert.ok(rebal.every((d) => d >= "2026-02-01"));
  assert.ok(rebal.includes("2026-03-20"));

  assert.equal(monthEnds(new Date("2026-02-01T00:00:00Z"), 1)[0], "2026-02-28"); // 2026 not a leap year
  assert.equal(monthEnds(new Date("2024-02-01T00:00:00Z"), 1)[0], "2024-02-29");

  const events = buildCalendarEvents({
    earnings: [{ symbol: "AAPL", date: "2026-01-20", hour: "amc" }],
    exDividends: [{ symbol: "MSFT", date: "2026-01-10" }],
    cpiDates: ["2026-01-14"],
    fomcDates: ["2026-01-28"],
  }, { windowStart: "2026-01-01", windowEnd: "2026-01-31" });
  assert.ok(events.every((e) => e.date >= "2026-01-01" && e.date <= "2026-01-31"));
  assert.ok(events.some((e) => e.type === "earnings"));
  assert.ok(events.some((e) => e.type === "opex")); // Jan opex falls inside the window
  assert.ok(events.every((e, i) => i === 0 || e.date >= events[i - 1].date)); // sorted

  const ics = toICS([{ date: "2026-01-20", title: "AAPL earnings, after close", detail: "Consensus EPS $1.50" }]);
  assert.ok(ics.startsWith("BEGIN:VCALENDAR"));
  assert.ok(ics.includes("DTSTART;VALUE=DATE:20260120"));
  assert.ok(ics.includes("SUMMARY:AAPL earnings\\, after close"));
  assert.ok(ics.trim().endsWith("END:VCALENDAR"));
});

test("news triage: response parsing, ranking, and stable headline keys", () => {
  const { parseTriageResponse, topItems, headlineKey } = require("../lib/newsTriage");

  const text = 'Here you go:\n[{"materiality":8,"direction":"negative","reason":"Guidance cut"},{"materiality":1,"direction":"neutral","reason":"Routine filing"}]';
  const parsed = parseTriageResponse(text, 2);
  assert.equal(parsed[0].materiality, 8);
  assert.equal(parsed[0].direction, "negative");
  assert.equal(parsed[1].materiality, 1);

  // Out-of-range / bad-type values are clamped, not thrown.
  const clamped = parseTriageResponse('[{"materiality":99,"direction":"bogus","reason":"x"}]', 1);
  assert.equal(clamped[0].materiality, 10);
  assert.equal(clamped[0].direction, "neutral");

  // Missing rows (model returned fewer than asked) degrade to neutral/zero rather than crashing.
  const short = parseTriageResponse("[{}]", 3);
  assert.equal(short.length, 3);
  assert.equal(short[2].materiality, 0);

  assert.equal(parseTriageResponse("not json at all", 2), null);

  const ranked = topItems([{ materiality: 2 }, { materiality: 9 }, { materiality: 0 }, { materiality: 5 }], 2);
  assert.deepEqual(ranked.map((r) => r.materiality), [9, 5]);

  assert.equal(headlineKey("AAPL", "same string"), headlineKey("aapl", " Same  string "));
  assert.notEqual(headlineKey("AAPL", "string a"), headlineKey("AAPL", "string b"));
  assert.notEqual(headlineKey("AAPL", "same string"), headlineKey("MSFT", "same string"));
  assert.match(headlineKey("AAPL", "x"), /^AAPL_[0-9a-f]{32}$/);

  // Strict mode refuses a reply whose row count does not match the headlines (positional mapping unsafe).
  assert.equal(parseTriageResponse('[{"materiality":5}]', 2, { strict: true }), null);
  assert.equal(parseTriageResponse('[{"materiality":5},{"materiality":2}]', 2, { strict: true }).length, 2);
});

test("supply-chain: customer-concentration extraction and economic-link gap", () => {
  const { extractCustomerMentions, economicLinkGap } = require("../lib/supplyChain");

  const text = `Risk Factors. Walmart Inc. accounted for approximately 17% of our net sales in fiscal 2025.
    No other customer accounted for more than 10% of our total revenue. Target Corporation represented approximately 8% of our revenue, a smaller share.
    Walmart Inc. accounted for approximately 15% of our net sales in fiscal 2024.`;
  const mentions = extractCustomerMentions(text);
  assert.equal(mentions.length, 1); // Target is below the 10% threshold, so it's excluded
  assert.equal(mentions[0].customer, "Walmart Inc.");
  assert.equal(mentions[0].pct, 17); // keeps the higher of the two duplicate mentions

  assert.deepEqual(extractCustomerMentions("Nothing relevant here."), []);

  close(economicLinkGap(0.1, 0.03), 0.07, 1e-9);
  assert.equal(economicLinkGap(null, 0.03), null);
});

test("forced sellers: tax-loss window and spinoff detection", () => {
  const { isTaxLossCandidate, looksLikeSpinoff } = require("../lib/forcedSellers");

  assert.equal(isTaxLossCandidate({ ytdReturnPct: -25, asOfMonth: 12 }), true);
  assert.equal(isTaxLossCandidate({ ytdReturnPct: -25, asOfMonth: 6 }), false, "only screened in Nov/Dec");
  assert.equal(isTaxLossCandidate({ ytdReturnPct: -10, asOfMonth: 12 }), false, "not down enough");
  assert.equal(isTaxLossCandidate({ ytdReturnPct: -25, asOfMonth: 11 }), true);
  assert.equal(isTaxLossCandidate({ ytdReturnPct: null, asOfMonth: 12 }), false);

  assert.equal(looksLikeSpinoff({ items: "2.01,9.01", description: "Completion of the spin-off of XYZ Co." }), true);
  assert.equal(looksLikeSpinoff({ items: "2.01", description: "Sale of a manufacturing plant" }), false);
  assert.equal(looksLikeSpinoff({ items: "5.02", description: "spin-off announcement" }), false, "wrong item code");
});

test("options positioning: Black-Scholes gamma/delta, max pain, skew, expected move", () => {
  const { normalCdf, bsGamma, bsDelta, putCallRatio, maxPain, expectedMove, ivSkew, dealerGammaByStrike } = require("../lib/options");

  close(normalCdf(0), 0.5, 1e-6);
  assert.ok(normalCdf(3) > 0.998);
  assert.ok(normalCdf(-3) < 0.002);

  // Deep ITM call delta -> 1, deep OTM call delta -> 0, ATM roughly 0.5-ish.
  const atmDelta = bsDelta(100, 100, 0.25, 0.3, 0, "call");
  assert.ok(atmDelta > 0.5 && atmDelta < 0.65); // positive drift term pushes it a bit above 0.5
  assert.ok(bsDelta(100, 50, 0.25, 0.3, 0, "call") > 0.95);
  assert.ok(bsDelta(100, 200, 0.25, 0.3, 0, "call") < 0.05);
  const putDelta = bsDelta(100, 100, 0.25, 0.3, 0, "put");
  assert.ok(putDelta < 0 && putDelta > -0.5);
  assert.equal(bsGamma(100, 100, 0, 0.3), null); // zero time to expiry is undefined, not a crash

  const calls = [{ strike: 95, openInterest: 100 }, { strike: 100, openInterest: 200 }, { strike: 105, openInterest: 50 }];
  const puts = [{ strike: 95, openInterest: 300 }, { strike: 100, openInterest: 100 }, { strike: 105, openInterest: 10 }];
  const pc = putCallRatio(calls, puts);
  close(pc.oiRatio, 410 / 350, 1e-9);

  const pain = maxPain(calls, puts);
  assert.ok([95, 100, 105].includes(pain));

  close(expectedMove(3, 2.5, 100), 0.055, 1e-9);
  assert.equal(expectedMove(null, 2.5, 100), null);

  const skew = ivSkew(
    [{ strike: 110, impliedVolatility: 0.25 }],
    [{ strike: 90, impliedVolatility: 0.35 }],
    100,
  );
  close(skew.skew, 0.1, 1e-9);
  assert.ok(skew.skew > 0, "downside puts usually cost more (the normal volatility smirk)");

  const gammaRows = dealerGammaByStrike(
    [{ strike: 100, openInterest: 500, impliedVolatility: 0.3 }],
    [{ strike: 95, openInterest: 500, impliedVolatility: 0.3 }],
    100, 0.1,
  );
  assert.equal(gammaRows.length, 2);
  assert.ok(gammaRows.every((r) => Number.isFinite(r.gammaExposure)));
  assert.ok(gammaRows[0].strike < gammaRows[1].strike); // sorted ascending
});

test("index event radar: Russell reconstitution date and S&P eligibility screen", () => {
  const { russellReconstitutionDate, sp500EligibilityCheck } = require("../lib/indexRadar");

  // June 2026: June 30 is a Tuesday, so the last Friday of June is the 26th.
  assert.equal(russellReconstitutionDate(2026), "2026-06-26");

  const eligible = sp500EligibilityCheck({ marketCap: 30e9, trailingQuarterEarnings: [1e9, 1e9, 1e9, 1e9], latestQuarterEarnings: 1e9, publicFloatPct: 0.9 });
  assert.equal(eligible.eligible, true);

  const tooSmall = sp500EligibilityCheck({ marketCap: 5e9, trailingQuarterEarnings: [1e9, 1e9, 1e9, 1e9], latestQuarterEarnings: 1e9, publicFloatPct: 0.9 });
  assert.equal(tooSmall.eligible, false);
  assert.ok(tooSmall.reasons.some((r) => /Market cap/.test(r)));

  const unprofitable = sp500EligibilityCheck({ marketCap: 30e9, trailingQuarterEarnings: [1e9, 1e9, 1e9, -5e9], latestQuarterEarnings: -1e9, publicFloatPct: 0.9 });
  assert.equal(unprofitable.eligible, false);
  assert.ok(unprofitable.reasons.some((r) => /Latest quarter/.test(r)));
  assert.ok(unprofitable.reasons.some((r) => /trailing four quarters/.test(r)));

  const lowFloat = sp500EligibilityCheck({ marketCap: 30e9, trailingQuarterEarnings: [1e9, 1e9, 1e9, 1e9], latestQuarterEarnings: 1e9, publicFloatPct: 0.3 });
  assert.equal(lowFloat.eligible, false);
});

test("base-rate panel: buckets, forward returns and distribution stats", () => {
  const { sizeBucket, valuationBucket, matchesBucket, oneYearForwardReturns, distributionStats } = require("../lib/baseRate");

  assert.equal(sizeBucket(300e9), "mega");
  assert.equal(sizeBucket(50e9), "large");
  assert.equal(sizeBucket(5e9), "mid");
  assert.equal(sizeBucket(0.5e9), "small");
  assert.equal(sizeBucket(null), null);

  assert.equal(valuationBucket(0.1), "value");
  assert.equal(valuationBucket(0.05), "blend");
  assert.equal(valuationBucket(0.01), "growth");
  assert.equal(valuationBucket(-0.02), "growth");

  const target = { sector: "Technology", sizeBucket: "large", valuationBucket: "growth" };
  assert.equal(matchesBucket({ sector: "Technology", sizeBucket: "large", valuationBucket: "growth" }, target), true);
  assert.equal(matchesBucket({ sector: "Technology", sizeBucket: "large", valuationBucket: "value" }, target), false);
  assert.equal(matchesBucket({ sector: "Healthcare", sizeBucket: "large", valuationBucket: "growth" }, target), false);
  assert.equal(matchesBucket({ sector: "Technology", sizeBucket: "large" }, target), true); // unknown valuation = soft match

  const series = Array.from({ length: 260 }, (_, i) => ({ date: `d${i}`, close: 100 * 1.001 ** i }));
  const returns = oneYearForwardReturns(series);
  assert.equal(returns.length, 260 - 252);
  assert.ok(returns.every((r) => r > 0));

  const stats = distributionStats([-0.2, -0.1, 0, 0.1, 0.2, 0.3]);
  close(stats.mean, (-0.2 - 0.1 + 0 + 0.1 + 0.2 + 0.3) / 6, 1e-9);
  assert.equal(stats.n, 6);
  close(stats.pctPositive, 3 / 6, 1e-9);
  assert.equal(distributionStats([]), null);
});

test("FINRA short-volume file parsing", () => {
  const { parseShortVolumeFile } = require("../lib/sources/finra");
  const text = "Date|Symbol|ShortVolume|ShortExemptVolume|TotalVolume|Market\n20260102|AAPL|1000|50|4000|Q\n20260102|MSFT|500|0|2000|Q\n";
  const rows = parseShortVolumeFile(text);
  assert.deepEqual(rows.AAPL, { shortVolume: 1000, totalVolume: 4000 });
  assert.deepEqual(rows.MSFT, { shortVolume: 500, totalVolume: 2000 });
  assert.equal(rows.GOOG, undefined);
  assert.deepEqual(parseShortVolumeFile("Date|Symbol|ShortVolume|ShortExemptVolume|TotalVolume|Market\n"), {});
});

test("signals refresh: stops at the time budget and resumes stalest-first", async () => {
  const adb = require("../lib/db");
  const { refreshSignals, storedSignals } = require("../lib/signals");
  await adb.run("DELETE FROM positions");
  await adb.run("DELETE FROM watchlist");
  await adb.run("INSERT INTO positions (symbol, shares) VALUES (?, ?)", ["AAA", 1]);
  await adb.run("INSERT INTO positions (symbol, shares) VALUES (?, ?)", ["BBB", 1]);
  await adb.run("INSERT INTO watchlist (symbol) VALUES (?)", ["CCC"]);

  // Fake clock: each compute takes 10 "seconds".
  let clock = Date.parse("2026-01-05T12:00:00Z");
  const now = () => clock;
  const calls = [];
  const compute = async (symbol, { owned }) => {
    calls.push(symbol);
    clock += 10000;
    return { alerts: [{ type: "short", level: "watch", symbol, title: `${symbol} flagged`, owned }], crowding: null };
  };

  const first = await refreshSignals({ budgetMs: 15000, compute, now });
  assert.equal(first.refreshed, 2); // second compute starts at 10s < 15s budget, third at 20s does not
  assert.equal(first.remaining, 1);
  assert.equal(first.total, 3);

  const second = await refreshSignals({ budgetMs: 15000, compute, now });
  assert.equal(second.refreshed, 1);
  assert.equal(second.remaining, 0);
  assert.equal(new Set(calls).size, 3, "every tracked symbol computed exactly once across runs");

  // Fresh results are not recomputed until they age past maxAgeMs.
  const third = await refreshSignals({ budgetMs: 15000, compute, now });
  assert.equal(third.refreshed, 0);

  // A manual refresh (`since`) recomputes everything older than the click, stalest first.
  clock += 60000;
  const since = clock;
  const manual = await refreshSignals({ budgetMs: 100000, since, compute, now });
  assert.equal(manual.refreshed, 3);
  assert.deepEqual(calls.slice(-3).slice(0, 2), calls.slice(0, 2), "stalest symbols go first");
  const again = await refreshSignals({ budgetMs: 100000, since, compute, now });
  assert.equal(again.refreshed, 0, "a manual refresh terminates");

  const stored = await storedSignals();
  assert.equal(stored.length, 3);
  assert.ok(stored.find((s) => s.symbol === "CCC").alerts[0].owned === false);
  assert.ok(stored.find((s) => s.symbol === "AAA").alerts[0].owned === true);

  // Sold / unwatched names drop out of the stored view.
  await adb.run("DELETE FROM watchlist WHERE symbol = ?", ["CCC"]);
  assert.deepEqual((await storedSignals()).map((s) => s.symbol).sort(), ["AAA", "BBB"]);
  await adb.run("DELETE FROM positions");
  await adb.run("DELETE FROM signals");
});

test("Today: market-news filter, tidy, holdings matching and relevance", () => {
  const mn = require("../lib/marketNews");
  const items = [
    { headline: "Oil rises on supply worries - Reuters", source: "Reuters", summary: "Oil rises on supply worries  Reuters", url: "https://a", datetime: "2026-10-07T10:00:00Z" },
    { headline: "Oil rises on supply worries", source: "CNBC", summary: "", url: "https://b", datetime: "2026-10-07T09:00:00Z" }, // duplicate story
    { headline: "Prime minister visits flood zone", source: "Reuters", summary: "", url: "https://c", datetime: "2026-10-07T11:00:00Z" },
    { headline: "Apollo Global Management raises new fund", source: "CNBC", summary: "The firm said...", url: "https://d", datetime: "2026-10-07T08:00:00Z" },
  ];
  const kept = mn.filterMarketNews(items);
  assert.deepEqual(kept.map((h) => h.url), ["https://a", "https://d"]); // politics dropped, duplicate collapsed, newest first
  assert.equal(kept[0].headline, "Oil rises on supply worries"); // " - Reuters" suffix removed
  assert.equal(kept[0].summary, ""); // summary that only repeats the headline removed
  assert.equal(mn.dedupeNews(items).length, 3); // recap input keeps world news

  const holdings = [{ symbol: "APO", name: "Apollo Global Management, Inc." }, { symbol: "ON", name: "ON Semiconductor Corporation" }];
  assert.deepEqual(mn.mentionedHoldings(items[3], holdings), ["APO"]);
  assert.deepEqual(mn.mentionedHoldings({ headline: "Turn ON the lights", summary: "" }, holdings), []); // bare ticker words don't match
  assert.deepEqual(mn.mentionedHoldings({ headline: "Shares of X (ON) jump", summary: "" }, holdings), ["ON"]);

  const now = Date.parse("2026-10-07T12:00:00Z");
  const news = {
    APO: [
      { headline: "SpaceX wants to borrow $40 billion", summary: "Musk's company...", url: "u1", datetime: "2026-10-07T10:00:00Z" }, // loosely tagged, not about Apollo
      { headline: "APO stock slips after earnings", summary: "", url: "u2", datetime: "2026-10-07T09:00:00Z" },
      { headline: "Apollo Global Management hires", summary: "", url: "u3", datetime: "2026-10-01T09:00:00Z" }, // too old
    ],
  };
  const r = mn.recentHoldingNews(news, { now, withinHours: 36, names: { APO: "Apollo Global Management, Inc." } });
  assert.deepEqual(r.map((g) => g.items.map((i) => i.url)), [["u2"]]);
});

test("Today: Fed calendar and RSS parsing", () => {
  const { parseFedCalendar, parseRss } = require("../lib/marketNews");
  const cal = { events: [
    { type: "FOMC", title: "FOMC Meeting", month: "2026-09", days: "16", time: "2:00 p.m.", description: "&lt;p&gt;Two-day meeting, September 15 - 16&lt;/p&gt;" },
    { type: "FOMC", title: "FOMC Press Conference", month: "2026-10", days: "28", time: "2:30 p.m." },
    { type: "FOMC", title: "FOMC Meeting", month: "2026-10", days: "28", time: "2:00 p.m.", description: "&lt;p&gt;Two-day meeting, October 27 - 28&lt;/p&gt;" },
    { type: "FOMC", title: "FOMC Minutes", month: "2026-11", days: "18" },
    { type: "Speeches", title: "Speech", month: "2026-10", days: "9" },
  ] };
  const f = parseFedCalendar(cal, { today: "2026-10-08" });
  assert.equal(f.nextMeeting.date, "2026-10-28");
  assert.equal(f.nextMeeting.detail, "Two-day meeting, October 27 - 28");
  assert.equal(f.lastMeeting.date, "2026-09-16");
  assert.equal(f.nextMinutes.date, "2026-11-18");
  assert.deepEqual(f.meetingDates, ["2026-09-16", "2026-10-28"]);
  assert.equal(parseFedCalendar(null).nextMeeting, null);

  const xml = `<rss><channel><item><title>Federal Reserve issues FOMC statement</title><link><![CDATA[https://www.federalreserve.gov/a.htm]]></link><pubDate><![CDATA[Wed, 16 Sep 2026 18:00:00 GMT]]></pubDate></item>
    <item><title>Minutes &amp; more</title><link><![CDATA[https://www.federalreserve.gov/b.htm]]></link><pubDate>Wed, 7 Oct 2026 18:00:00 GMT</pubDate></item>
    <item><title>Bad link</title><link>javascript:alert(1)</link></item></channel></rss>`;
  const items = parseRss(xml);
  assert.deepEqual(items.map((i) => i.title), ["Minutes & more", "Federal Reserve issues FOMC statement"]); // newest first, unsafe link dropped
});

test("Today: edition schedule (New York time), 3-day window and recap validation", () => {
  const mn = require("../lib/marketNews");
  const at = (iso) => new Date(iso);
  // 2026-10-07 is a Wednesday; New York is UTC-4 in October.
  assert.equal(mn.dueSlot(at("2026-10-07T11:59:00Z"), []), null); // 7:59 AM
  assert.deepEqual(mn.dueSlot(at("2026-10-07T12:00:00Z"), []), { date: "2026-10-07", slot: "premarket" });
  assert.deepEqual(mn.dueSlot(at("2026-10-07T17:00:00Z"), ["premarket"]), { date: "2026-10-07", slot: "midday" });
  assert.equal(mn.dueSlot(at("2026-10-07T17:00:00Z"), ["midday"]), null); // missed premarket is never back-filled late
  assert.deepEqual(mn.dueSlot(at("2026-10-08T01:00:00Z"), ["premarket", "midday"]), { date: "2026-10-07", slot: "postmarket" }); // 9 PM NY, still Oct 7
  assert.equal(mn.dueSlot(at("2026-10-10T15:00:00Z"), []), null); // Saturday
  assert.deepEqual(mn.slotsStarted("2026-10-07", at("2026-10-07T13:00:00Z")), ["premarket"]);
  assert.deepEqual(mn.slotsStarted("2026-10-06", at("2026-10-07T13:00:00Z")), ["premarket", "midday", "postmarket"]);
  assert.deepEqual(mn.slotsStarted("2026-10-08", at("2026-10-07T13:00:00Z")), []);
  assert.deepEqual(mn.recentWeekdays(at("2026-10-12T15:00:00Z")), ["2026-10-12", "2026-10-09", "2026-10-08", "2026-10-07"]); // Monday skips the weekend

  const input = mn.buildRecapInput({ date: "2026-10-07", edition: "Midday", snapshot: [{ label: "S&P 500", price: 7801.77, changePct: -0.22 }], headlines: [{ headline: "A", url: "https://a", source: "Reuters" }], holdingNews: [{ symbol: "APO", items: [{ headline: "B", url: "https://b", source: "CNBC" }] }], holdings: ["APO"] });
  assert.equal(input.sources.length, 2);
  assert.match(input.text, /\[1\] A/);
  assert.match(input.text, /\[2\] APO: B/);
  assert.match(input.text, /Midday edition/);
  const parsed = mn.parseRecap(JSON.stringify({ bullets: [{ text: " Stocks fell. ", sources: [1, 7, 1] }, { text: "", sources: [] }], forUs: [{ text: "APO news", sources: [2] }] }), 2);
  assert.deepEqual(parsed, { bullets: [{ text: "Stocks fell.", sources: [1] }], forUs: [{ text: "APO news", sources: [2] }] });
  assert.equal(mn.parseRecap("not json", 2), null);
  // Inline source markers are removed (the page draws its own); other numbers in parentheses stay.
  assert.equal(mn.parseRecap({ bullets: [{ text: "Oil rose (1), yields fell [2] (fiscal (2027)).", sources: [1, 2] }], forUs: [] }, 2).bullets[0].text, "Oil rose, yields fell (fiscal (2027)).");
  assert.equal(mn.parseRecap({ bullets: [], forUs: [] }, 2), null);
});

test("Today recap: OpenAI request/response handling and provider choice", async () => {
  const saved = { key: process.env.OPENAI_API_KEY, fetch: globalThis.fetch };
  process.env.OPENAI_API_KEY = "test-key";
  const openai = require("../lib/sources/openai");
  let body = null;
  globalThis.fetch = async (url, init) => {
    body = JSON.parse(init.body);
    return new Response(JSON.stringify({
      status: "completed", model: "gpt-5-nano-2025-08-07",
      output: [{ type: "reasoning", summary: [] }, { type: "message", content: [{ type: "output_text", text: '{"bullets":[{"text":"x","sources":[1]}],"forUs":[]}' }] }],
      usage: { input_tokens: 5000, output_tokens: 2000 },
    }), { status: 200 });
  };
  try {
    const out = await openai.marketRecap("input text");
    assert.equal(body.model, "gpt-6-luna");
    assert.equal(body.text.format.type, "json_schema");
    assert.equal(body.text.format.strict, true);
    assert.equal(body.input[1].content, "input text");
    assert.equal(out.text, '{"bullets":[{"text":"x","sources":[1]}],"forUs":[]}');
    assert.deepEqual(out.usage, { input: 5000, output: 2000 });
    assert.deepEqual(openai.priceFor(out.model), { input: 0.05, output: 0.40 }); // dated snapshot name still priced
    assert.equal(openai.priceFor("some-new-model"), null);

    globalThis.fetch = async () => new Response(JSON.stringify({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [] }), { status: 200 });
    await assert.rejects(openai.marketRecap("x"), /cut off/);
    globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: "Incorrect API key" } }), { status: 401 });
    await assert.rejects(openai.marketRecap("x"), /401.*Incorrect API key/);
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = saved.key;
  }

  const { buildRecapInput } = require("../lib/marketNews");
  assert.match(buildRecapInput({ date: "d", marketState: "PRE" }).text, /most recent completed session/);
  assert.match(buildRecapInput({ date: "d", marketState: "REGULAR" }).text, /so far today/);
});

test("Holdings time frames: base close for 5D / 1M / 3M / YTD / 1Y", () => {
  const { basesFor, periodStartDates } = require("../lib/periods");
  // Weekday bars from 2024-09-02 to 2026-10-08, close rising by 1 each session.
  const bars = [];
  let c = 100;
  for (let d = new Date("2024-09-02T12:00:00Z"); d <= new Date("2026-10-08T12:00:00Z"); d = new Date(d.getTime() + 864e5)) {
    const w = d.getUTCDay();
    if (w && w < 6) bars.push({ date: d.toISOString().slice(0, 10), close: c++ });
  }
  const b = basesFor(bars);
  assert.equal(b["5d"].date, "2026-10-01"); // 5 sessions before Thu Oct 8
  assert.equal(b["1m"].date, "2026-09-08");
  assert.equal(b["3m"].date, "2026-07-08");
  assert.equal(b.ytd.date, "2025-12-31"); // last close of the prior year
  assert.equal(b["1y"].date, "2025-10-08");
  // A start date on a weekend falls back to the Friday before.
  assert.equal(basesFor(bars.filter((x) => x.date <= "2026-09-07"))["1m"].date, "2026-08-07");
  assert.deepEqual(periodStartDates("2026-03-31")["1m"], "2026-02-28"); // month-end clamp
  assert.equal(basesFor(bars.slice(-3))["5d"], null); // not enough history
  assert.deepEqual(basesFor([]), { "5d": null, "1m": null, "3m": null, ytd: null, "1y": null });
});

test("Today briefing: real photos only, 30-second read, portfolio day, sparkline points", () => {
  const mn = require("../lib/marketNews");
  assert.equal(mn.realImage("https://static2.finnhub.io/file/finnhub/logo/reuters_logo.jpeg"), null); // outlet logo, not a photo
  assert.equal(mn.realImage("https://s.yimg.com/rz/stage/p/yahoo_finance_en-US_h_p_finance_2.png"), null);
  assert.equal(mn.realImage("http://insecure.example/a.jpg"), null);
  assert.equal(mn.realImage("https://image.cnbcfm.com/api/v1/image/1.jpeg?w=1920"), "https://image.cnbcfm.com/api/v1/image/1.jpeg?w=1920");
  assert.equal(mn.tidyItem({ headline: "x", url: "u", image: "https://static2.finnhub.io/file/finnhub/logo/x.jpeg" }).image, null);

  const pf = mn.portfolioDay(
    [{ symbol: "A", shares: 10 }, { symbol: "B", shares: 5 }, { symbol: "C", shares: 1 }],
    { A: { change: 2, changePct: 4, previousClose: 50 }, B: { change: -1, changePct: -2, previousClose: 50 } },
  );
  assert.equal(pf.dayChange, 15); // 10×2 − 5×1
  assert.ok(Math.abs(pf.dayPct - 2) < 1e-9); // 15 / (500 + 250)
  assert.deepEqual([pf.up, pf.down, pf.covered, pf.total], [1, 1, 2, 3]);
  assert.deepEqual(pf.best.map((r) => r.symbol), ["A"]);
  assert.deepEqual(pf.worst.map((r) => r.symbol), ["B"]);
  assert.equal(mn.portfolioDay([{ symbol: "A", shares: 1 }], {}), null);

  const lines = mn.briefingLines({
    snapshot: [
      { symbol: "^GSPC", label: "S&P 500", changePct: -0.22 }, { symbol: "^IXIC", label: "Nasdaq", changePct: 0.1 },
      { symbol: "CL=F", label: "Oil (WTI)", changePct: 3.5 }, { symbol: "^VIX", label: "VIX", changePct: 0.4 },
    ],
    portfolio: { dayPct: 0, dayChange: 0, up: 3, down: 3 }, marketState: "PRE",
  });
  assert.equal(lines[0], "The S&P 500 fell 0.22% in the last session; the Nasdaq rose 0.10%.");
  assert.equal(lines[1], "Oil (WTI) rose 3.50%, the biggest move among the markets tracked here.");
  assert.equal(lines[2], "Our holdings were flat (+$0): 3 up, 3 down.");
  assert.match(mn.briefingLines({ snapshot: [{ symbol: "^GSPC", label: "S&P 500", changePct: 1 }], marketState: "REGULAR" })[0], /so far today/);
  assert.equal(mn.briefingLines({ snapshot: [{ symbol: "^GSPC", label: "S&P 500", changePct: 0.1 }, { symbol: "GC=F", label: "Gold", changePct: 0.5 }] }).length, 1); // small moves aren't called out

  const pts = mn.sparkPoints(Array.from({ length: 131 }, (_, i) => ({ close: i })), 80);
  assert.equal(pts.length, 80);
  assert.equal(pts[0], 0);
  assert.equal(pts.at(-1), 130);
  assert.deepEqual(mn.sparkPoints([{ close: 1 }, { close: null }, { close: 2 }]), [1, 2]);
});

test("Dividends: annual rate, payments per year and new ex-dates since tracking began", () => {
  const { annualRate, paymentsPerYear, newExDates } = require("../lib/dividends");
  const events = [
    { exDate: "2025-09-12", amount: 0.825 }, // more than a year before "today"
    { exDate: "2025-12-05", amount: 0.825 }, { exDate: "2026-03-13", amount: 0.945 },
    { exDate: "2026-06-05", amount: 0.945 }, { exDate: "2026-09-11", amount: 0.945 },
    { exDate: "2026-10-09", amount: 0.945 }, { exDate: "2026-12-04", amount: 0.945 },
  ];
  const today = "2026-10-09";
  assert.deepEqual(annualRate({ declaredRate: 3.78, events, today }), { rate: 3.78, basis: "declared" });
  const trailing = annualRate({ declaredRate: undefined, events, today }); // ETF case: sum of the last 12 months
  assert.equal(trailing.basis, "trailing 12 months");
  assert.ok(Math.abs(trailing.rate - (0.825 + 0.945 * 4)) < 1e-9);
  assert.deepEqual(annualRate({ declaredRate: 0, events: [], today }), { rate: 0, basis: null });
  assert.equal(paymentsPerYear(events, "2026-09-30"), 4); // quarterly: ~91-day gaps
  assert.equal(paymentsPerYear(events.slice(2, 5), "2026-10-09"), 4); // only 3 dates in view, still quarterly
  assert.equal(paymentsPerYear([{ exDate: "2026-01-02", amount: 1 }], today), 1);
  // Only ex-dates from tracking start through today, and not already logged.
  assert.deepEqual(newExDates(events, { since: "2026-10-08", today, logged: new Set() }).map((e) => e.exDate), ["2026-10-09"]);
  assert.deepEqual(newExDates(events, { since: "2026-10-08", today, logged: new Set(["2026-10-09"]) }), []);
  assert.deepEqual(newExDates(events, { since: "2026-10-08", today: "2026-10-07" }), []);
});

test("chat: mentions, edit window, delete rights, image sniffing", () => {
  const chat = require("../lib/chat");
  const members = [{ id: 1, name: "Ana Lee" }, { id: 11, name: "Ben Park" }, { id: 12, name: "Ben Ortiz" }];
  assert.deepEqual(chat.parseMentions("thanks @ana!", members), [1]);
  assert.deepEqual(chat.parseMentions("@Ben can you look", members), [], "a shared first name needs the full name");
  assert.deepEqual(chat.parseMentions("@ben ortiz can you look", members), [12]);
  assert.deepEqual(chat.parseMentions("email ana@lee.com", members), [], "not an @mention");
  const now = Date.parse("2026-10-08T12:00:00Z");
  const msg = { memberId: 1, createdAt: "2026-10-08 11:50:00", deletedAt: null };
  assert.equal(chat.canEdit(msg, { id: 1 }, now), true);
  assert.equal(chat.canEdit(msg, { id: 1 }, now + 10 * 60e3), false, "15-minute window");
  assert.equal(chat.canEdit(msg, { id: 11 }, now), false);
  assert.equal(chat.canDelete(msg, { id: 11, isAdmin: true }), true);
  assert.equal(chat.canDelete({ ...msg, deletedAt: "x" }, { id: 1 }), false);
  assert.equal(chat.sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), "image/jpeg");
  assert.equal(chat.sniffImage(Buffer.from("<svg xmlns='x'></svg>")), null);
  assert.throws(() => chat.cleanMessage({ body: "", attachment: { kind: "page", pageRef: "#/today" } }) && chat.cleanMessage({}), /Write a message/);
});

test("symbol search: company names, share classes, owned first, foreign duplicates dropped", () => {
  const { rankSymbols, directoryMatches, normName } = require("../lib/symbolSearch");
  assert.equal(normName("COSTCO WHOLESALE CORP /NEW"), "costco wholesale");
  assert.equal(normName("The Hershey Company"), normName("HERSHEY CO"));
  const hershey = rankSymbols("hershey", [
    { symbol: "HSY.HM", name: "Hershey Co", source: "yahoo", yahooRank: 1 },
    { symbol: "HSHY34.SA", name: "The Hershey Company", source: "yahoo", yahooRank: 2 },
    { symbol: "HSY", name: "HERSHEY CO", source: "sec" },
    { symbol: "HSY", name: "The Hershey Company", source: "yahoo", yahooRank: 0, exchange: "NYQ" },
    { symbol: "HSY=F", name: "Hershey futures", source: "yahoo", type: "FUTURE" },
  ]);
  assert.deepEqual(hershey.map((r) => r.symbol), ["HSY"]);
  assert.equal(hershey[0].name, "The Hershey Company", "Yahoo's name wins over SEC's");
  // Exact ticker beats a name match; owned beats an unowned match of the same strength.
  const g = rankSymbols("google", [
    { symbol: "DEPW", name: "Google DeepMind ETF", source: "yahoo", yahooRank: 0 },
    { symbol: "GOOG", name: "Alphabet Inc.", source: "fund", owned: true },
    { symbol: "GOOG", name: "Alphabet Inc.", source: "yahoo", yahooRank: 2 },
  ]);
  assert.equal(g[0].symbol, "GOOG");
  assert.equal(rankSymbols("aapl", [{ symbol: "AAPL", name: "Apple Inc.", source: "sec" }, { symbol: "AAPU", name: "Apple 2x ETF", source: "yahoo", yahooRank: 0 }])[0].symbol, "AAPL");
  // People type BRK.B; SEC and Yahoo spell it BRK-B.
  const dir = [{ ticker: "BRK-B", name: "BERKSHIRE HATHAWAY INC" }, { ticker: "BRK-A", name: "BERKSHIRE HATHAWAY INC" }, { ticker: "MSFT", name: "MICROSOFT CORP" }];
  assert.equal(rankSymbols("brk.b", directoryMatches("brk.b", dir))[0].symbol, "BRK-B");
  assert.deepEqual(directoryMatches("microsoft", dir).map((r) => r.symbol), ["MSFT"]);
  assert.deepEqual(rankSymbols("", dir), []);
});

test("analytics: rolling beta/correlation and the correlation trend verdict", () => {
  const bench = days(400, (i) => 100 * (1 + 0.02 * Math.sin(i / 3)) * (1 + i * 0.0005));
  const rb = A.returns(bench.map((p) => p.close));
  const lev = [{ date: bench[0].date, close: 100 }];
  rb.forEach((x, i) => lev.push({ date: bench[i + 1].date, close: lev[i].close * (1 + 2 * x) }));
  const r = A.rollingStats(lev, bench, 63);
  assert.equal(r.dates.length, rb.length - 63 + 1);
  assert.equal(r.dates.at(-1), bench.at(-1).date);
  for (const b of r.beta) close(b, 2, 1e-6);
  for (const c of r.correlation) close(c, 1, 1e-6);
  // Matches the full-sample beta when the window covers everything.
  close(A.rollingStats(lev, bench, rb.length).beta[0], A.riskProfile(lev, bench).beta, 1e-9);
  assert.equal(A.rollingStats(lev.slice(0, 30), bench, 63), null, "window longer than the data");

  // An asset that is pure noise for the first half, then tracks the benchmark: correlation rises.
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.04;
  const mixed = [{ date: bench[0].date, close: 100 }];
  rb.forEach((x, i) => mixed.push({ date: bench[i + 1].date, close: mixed[i].close * (1 + (i < 200 ? rand() : x)) }));
  const t = A.correlationTrend(A.rollingStats(mixed, bench, 63), "SPY");
  assert.equal(t.direction, "up");
  assert.match(t.text, /rose from .* to .* over the past year/);
  assert.equal(A.correlationTrend(r, "SPY").direction, "flat");
  assert.equal(A.correlationTrend(null), null);
});

test("chart indicators: SMA, EMA, Bollinger, RSI, MACD, ATR, VWAP, Heikin Ashi", async () => {
  const I = await import("../public/indicators.js");
  assert.deepEqual(I.sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
  // EMA(3) seeded with SMA(1,2,3)=2, k=0.5: 4*.5+2*.5=3, 5*.5+3*.5=4.
  assert.deepEqual(I.ema([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
  const bb = I.bollinger([5, 5, 5, 5], 3, 2);
  assert.deepEqual([bb.mid[3], bb.upper[3], bb.lower[3]], [5, 5, 5]);
  const b2 = I.bollinger([1, 2, 3], 3, 1);
  close(b2.upper[2], 2 + Math.sqrt(2 / 3), 1e-12);
  // Only gains → 100; only losses → 0; flat → 50.
  assert.equal(I.rsi([1, 2, 3, 4, 5, 6], 3).at(-1), 100);
  assert.equal(I.rsi([6, 5, 4, 3, 2, 1], 3).at(-1), 0);
  assert.equal(I.rsi([2, 2, 2, 2, 2], 3).at(-1), 50);
  assert.equal(I.rsi([1, 2], 14).every((v) => v === null), true);
  // Wilder smoothing by hand: first averages gain .5 / loss 0 (RSI 100), then gain .25 / loss .5.
  const r = I.rsi([10, 11, 11, 10], 2);
  assert.equal(r[2], 100);
  close(r[3], 100 - 100 / (1 + 0.25 / 0.5), 1e-12);
  const m = I.macd(new Array(60).fill(10));
  assert.equal(m.macd.at(-1), 0);
  assert.equal(m.signal.at(-1), 0);
  assert.equal(m.macd[24], null);
  assert.equal(m.signal[25 + 7], null);
  assert.equal(m.signal[25 + 8], 0, "signal starts 9 bars after the MACD line");
  const bars = [
    { date: "d1", open: 10, high: 12, low: 9, close: 11, volume: 100 },
    { date: "d1", open: 11, high: 13, low: 10, close: 12, volume: 300 },
    { date: "d2", open: 12, high: 12, low: 8, close: 9, volume: 50 },
  ];
  const a = I.atr(bars, 2);
  close(a[1], (3 + 3) / 2);
  close(a[2], (3 * 1 + 4) / 2); // TR = max(12-8, |12-12|, |8-12|) = 4
  const v = I.vwap(bars);
  close(v[1], ((32 / 3) * 100 + (35 / 3) * 300) / 400, 1e-12);
  close(v[2], 29 / 3, 1e-12, "resets on a new day");
  const ha = I.heikinAshi(bars);
  close(ha[0].close, 10.5);
  close(ha[1].open, (ha[0].open + ha[0].close) / 2);
  assert.ok(ha.every((b) => b.high >= Math.max(b.open, b.close) && b.low <= Math.min(b.open, b.close)));
});

// SQLite-only: lib/backup.js uses VACUUM INTO and only runs when the app is on SQLite (Postgres has lib/backupPg.js).
test("backup: daily snapshot, newest few kept, hand-made backups untouched", { skip: process.env.DB_DRIVER === "postgres" && "SQLite-only feature" }, async () => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const Database = require("libsql");
  const adb = require("../lib/db");
  const { backupIfDue, listBackups } = require("../lib/backup");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pif-backup-"));
  await adb.exec("CREATE TABLE IF NOT EXISTS bk_probe (x)");
  await adb.run("DELETE FROM bk_probe");
  await adb.run("INSERT INTO bk_probe (x) VALUES (1)");
  process.env.BACKUP_DIR = path.join(dir, "b");
  process.env.BACKUP_KEEP = "2";
  fs.mkdirSync(process.env.BACKUP_DIR);
  fs.writeFileSync(path.join(process.env.BACKUP_DIR, "pif-manual.db"), "keep me");
  const day = 864e5, t0 = Date.parse("2026-01-01T00:00:00Z");
  assert.equal((await backupIfDue({ now: new Date(t0) })).ran, true);
  assert.equal((await backupIfDue({ now: new Date(t0 + 1000) })).ran, false, "one per day");
  for (let i = 1; i <= 3; i++) {
    const f = path.join(process.env.BACKUP_DIR, listBackups(process.env.BACKUP_DIR).at(-1));
    fs.utimesSync(f, new Date(t0 - 3 * day), new Date(t0 - 3 * day)); // age the newest so the next is due
    await backupIfDue({ now: new Date(t0 + i * day) });
  }
  assert.equal(listBackups(process.env.BACKUP_DIR).length, 2);
  assert.ok(fs.existsSync(path.join(process.env.BACKUP_DIR, "pif-manual.db")));
  const copy = new Database(path.join(process.env.BACKUP_DIR, listBackups(process.env.BACKUP_DIR).at(-1)));
  assert.equal(copy.prepare("SELECT x FROM bk_probe").get().x, 1);
  delete process.env.BACKUP_DIR; delete process.env.BACKUP_KEEP;
});

test("rate limit: consume allows up to max per window, then refuses", () => {
  const { consume } = require("../middleware/rateLimit");
  const key = `t|${Math.random()}`;
  assert.deepEqual([1, 2, 3, 4].map(() => consume(key, 3, 60000)), [true, true, true, false]);
  assert.equal(consume(`${key}x`, 3, 60000), true, "other keys are independent");
});

test("async password hashing matches the sync format both ways", async () => {
  const a = require("../middleware/auth");
  assert.equal(a.verifySecret("correct horse battery", await a.hashSecretAsync("correct horse battery")), true);
  assert.equal(await a.verifySecretAsync("correct horse battery", a.hashSecret("correct horse battery")), true);
  assert.equal(await a.verifySecretAsync("wrong", a.hashSecret("right")), false);
});
