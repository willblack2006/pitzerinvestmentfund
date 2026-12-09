// E5: earnings-week pack (FD-21), earnings reaction history (FD-17), sizing helper (FD-4), review queue (FD-8),
// monthly bear-case batch (FD-33). No test calls a real data source or AI provider.
require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert/strict");
const adb = require("../lib/db");
const { startServer } = require("./helpers");
const EH = require("../lib/earningsHistory");
const SZ = require("../lib/sizing");
const RQ = require("../lib/reviewQueue");
const BC = require("../lib/bearCaseBatch");
const PK = require("../lib/earningsPack");

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
const bars = (start, closes) => closes.map((c, i) => ({ date: new Date(Date.parse(`${start}T12:00:00Z`) + i * 864e5).toISOString().slice(0, 10), close: c }));
let setup;
const prep = async () => { setup ||= require("../lib/db/bootstrap").bootstrap(); return setup; };
const noKey = { apiKey: () => "" };

test("FD-17 reaction: after-close uses the next session, before-open uses the report day, both vs SPY", () => {
  const stock = bars("2026-01-01", [100, 100, 110, 110, 110, 110, 110, 121]); // 01-03 is 110
  const spy = bars("2026-01-01", [100, 100, 101, 101, 101, 101, 101, 101]);
  const amc = EH.reaction(stock, spy, "2026-01-02", "amc"); // base 01-02 close 100, next day 110
  near(amc.move1d, 0.1); near(amc.spy1d, 0.01); near(amc.vs1d, 0.09);
  near(amc.move5d, 0.1); // 01-07 = 110
  const bmo = EH.reaction(stock, spy, "2026-01-03", "bmo"); // base 01-02 close 100, report day 110
  near(bmo.move1d, 0.1);
  assert.equal(EH.reaction(stock, spy, "2026-01-02", "").timing, "assumed");
  assert.equal(EH.reaction(stock, spy, "2026-03-01", "amc").move1d, null); // no bars: left empty, not guessed
  const s = EH.summarize([amc, bmo]);
  assert.equal(s.n, 2); near(s.avgMove1d, 0.1); assert.equal(s.up, 2);
});

test("FD-17 without a Finnhub key it says so and shows no rows", async () => {
  const r = await EH.forSymbol("AAPL", { deps: { finnhub: noKey } });
  assert.equal(r.available, false); assert.match(r.reason, /Finnhub key/); assert.deepEqual(r.rows, []);
});

test("FD-17 builds rows from fake dates and prices", async () => {
  const finnhub = { apiKey: () => "k", getEarningsHistory: async () => [{ symbol: "X", date: "2026-01-02", hour: "amc", epsActual: 1.1, epsEstimate: 1 }] };
  const yahoo = { getChart: async (s) => (s === "SPY" ? bars("2026-01-01", [100, 100, 101, 101, 101, 101, 101]) : bars("2026-01-01", [100, 100, 110, 110, 110, 110, 110])) };
  const r = await EH.forSymbol("X", { deps: { finnhub, yahoo } });
  assert.equal(r.rows.length, 1); near(r.rows[0].move1d, 0.1); near(r.rows[0].surprisePct, 0.1);
});

test("FD-4 sizing: conviction, volatility scaling, caps and share classes combined", () => {
  const base = SZ.suggest({ symbol: "ZZZ", conviction: 4, vol: 25, rows: [], cashPct: 20, settings: { maxPositionPct: 10, minCashPct: 5 } });
  assert.equal(base.suggestedPct, 5); assert.equal(base.advisory, true); assert.equal(base.binding, null);
  const volatile = SZ.suggest({ symbol: "ZZZ", conviction: 4, vol: 50, rows: [], settings: { maxPositionPct: 10 } });
  assert.equal(volatile.suggestedPct, 2.5); // scale 0.5
  const capped = SZ.suggest({ symbol: "ZZZ", conviction: 5, vol: 25, rows: [{ symbol: "ZZZ", weight: 0.05 }], settings: { maxPositionPct: 8 } });
  assert.equal(capped.suggestedPct, 3); assert.equal(capped.binding, "position cap");
  const cls = SZ.suggest({ symbol: "GOOGL", conviction: 5, vol: 25, rows: [{ symbol: "GOOG", weight: 0.06 }], settings: { maxPositionPct: 8 } });
  assert.equal(cls.suggestedPct, 2); assert.equal(cls.binding, "share-class combined cap"); assert.match(cls.caps[0].label, /GOOG \+ GOOGL/);
  const cash = SZ.suggest({ symbol: "ZZZ", conviction: 5, vol: 25, rows: [], cashPct: 6, settings: { minCashPct: 5 } });
  assert.equal(cash.suggestedPct, 1); assert.equal(cash.binding, "minimum cash");
  assert.equal(SZ.suggest({ symbol: "ZZZ", rows: [] }).suggestedPct, null);
  assert.equal(SZ.suggest({ symbol: "ZZZ", conviction: 4, direction: "sell" }).suggestedPct, null);
  assert.equal(SZ.convictionOf(70), 4);
  assert.ok(SZ.suggest({ symbol: "ZZZ", conviction: 3, vol: null, rows: [] }).missing.some((m) => /Volatility/.test(m)));
});

test("FD-8 review queue score orders by need and explains itself", () => {
  const calm = RQ.score({ reviewAgeDays: 5, gainPct: 0.1, fromHighPct: -0.02, hasThesis: true, thesisAgeDays: 10, weakPillars: 0, earningsInDays: null });
  const needy = RQ.score({ reviewAgeDays: null, gainPct: -0.35, fromHighPct: -0.5, hasThesis: false, thesisAgeDays: null, weakPillars: 0, earningsInDays: 2 });
  assert.ok(needy.score > calm.score + 50);
  assert.ok(needy.reasons.includes("Never reviewed")); assert.ok(needy.reasons.some((r) => /Reports in 2 days/.test(r)));
  assert.equal(needy.parts.length, 4);
  assert.ok(RQ.score({ reviewAgeDays: 10, hasThesis: true, thesisAgeDays: 5, weakPillars: 1 }).reasons.some((r) => /weakened/.test(r)));
});

test("FD-21 pack without a key says so; with fakes it lists names, KPIs and the E4 agenda line", async () => {
  await prep();
  const off = await PK.build({ deps: { finnhub: noKey } });
  assert.equal(off.available, false); assert.match(off.reason, /Finnhub key/);
  await adb.run("INSERT INTO positions (symbol, shares, lastPrice, avgCost, totalCost, marketValue) VALUES ('PKA', 10, 50, 40, 400, 500) ON CONFLICT (symbol) DO NOTHING");
  const today = "2026-12-09";
  const finnhub = { apiKey: () => "k", getEarningsCalendar: async () => [{ symbol: "PKA", date: "2026-12-11", hour: "bmo", epsEstimate: 1.2 }], getEarningsHistory: async () => [{ symbol: "PKA", date: "2026-09-10", hour: "amc", epsActual: 1, epsEstimate: 0.9 }] };
  const yahoo = { getChart: async () => bars("2026-08-01", Array.from({ length: 80 }, (_, i) => 100 + i)) };
  const r = await PK.build({ today, deps: { finnhub, yahoo, valuation: async () => ({ rows: [{ symbol: "PKA", shares: 10, value: 500, weight: 0.05, gainPct: 0.25 }] }), pillars: async () => [{ text: "Growth over 10%", status: "intact", kpi: { metric: "fundamentals.revenueGrowthYoY", op: ">=", value: 0.1, label: "Revenue growth" } }] } });
  assert.equal(r.names.length, 1);
  const n = r.names[0];
  assert.equal(n.symbol, "PKA"); assert.equal(n.held, true); near(n.position.weightPct, 5); assert.match(n.kpis[0].kpi, /Revenue growth/);
  assert.equal(n.lastQuarters.length, 1); assert.ok(n.links.some(([, h]) => h === "#/research/PKA/thesis"));
  assert.match(r.agenda[0].title, /Earnings: PKA on 2026-12-11/);
});

test("FD-33 bear-case batch: skips cleanly when AI is off or budget spent, records why, dry run saves nothing, real run posts", async () => {
  await prep();
  const rows = [{ symbol: "BCA", shares: 1, price: 10, gainPct: 0.1 }, { symbol: "BCB", shares: 1, price: 10, gainPct: -0.2 }];
  const never = async () => { throw new Error("model must not be called"); };
  const budgetOk = { check: async () => {}, status: async () => ({ monthRemainingUsd: 5 }) };
  const now = new Date("2026-12-09T12:00:00Z");
  const off = await BC.run({ now, deps: { holdings: async () => rows, aiOn: () => false, budget: budgetOk, runBear: never } });
  assert.equal(off.status, "skipped"); assert.match(off.reason, /AI is switched off/);
  const spent = await BC.run({ now, deps: { holdings: async () => rows, aiOn: () => true, budget: { check: async () => { throw Object.assign(new Error("monthly AI budget is used up"), { code: "ai_month_cap" }); }, status: async () => ({}) }, runBear: never } });
  assert.equal(spent.status, "skipped"); assert.match(spent.reason, /budget/);
  const skips = await adb.many("SELECT reason FROM bear_cases WHERE month = '2026-12' AND symbol = '' AND status = 'skipped'");
  assert.equal(skips.length, 2);
  await BC.run({ now, deps: { holdings: async () => rows, aiOn: () => false, budget: budgetOk, runBear: never } }); // same reason again: no duplicate
  assert.equal((await adb.many("SELECT id FROM bear_cases WHERE month = '2026-12' AND symbol = '' AND status = 'skipped'")).length, 2);

  const dry = await BC.run({ dryRun: true, now, deps: { holdings: async () => rows, aiOn: () => true, budget: budgetOk, runBear: never } });
  assert.equal(dry.status, "dry_run"); assert.deepEqual(dry.planned, ["BCA", "BCB"]);
  assert.equal((await adb.many("SELECT id FROM bear_cases WHERE symbol <> ''")).length, 0);

  const posts = [];
  const out = await BC.run({ now, deps: { holdings: async () => rows, aiOn: () => true, budget: budgetOk, post: async (f) => posts.push(f),
    runBear: async (sym) => ({ runId: null, costUsd: 0.01, output: { bearCase: `Bear ${sym}`, risks: ["r"], whatWouldChangeMyMind: "x" } }) } });
  assert.deepEqual(out.done, ["BCA", "BCB"]); assert.equal(posts.length, 2); assert.equal(posts[0].kind, "agent_brief");
  const again = await BC.run({ now, deps: { holdings: async () => rows, aiOn: () => true, budget: budgetOk, runBear: never } });
  assert.match(again.reason, /already has/); // second pass the same month calls nothing

  // budget runs out part-way: the rest are skipped, with the reason
  const partial = await BC.run({ now: new Date("2027-01-05T00:00:00Z"), deps: { holdings: async () => rows, aiOn: () => true, budget: budgetOk, post: async () => {},
    runBear: async (sym) => { if (sym === "BCB") throw Object.assign(new Error("The fund's monthly AI budget is used up."), { code: "ai_month_cap" }); return { output: { bearCase: "b", risks: [], whatWouldChangeMyMind: "" } }; } } });
  assert.deepEqual(partial.done, ["BCA"]); assert.equal(partial.status, "skipped"); assert.match(partial.reason, /ran out after 1 of 2/);
});

test("E5 routes need sign-in; bear-case dry run is admin-only; endpoints answer", async () => {
  const s = await startServer({ shareDb: true });
  try {
    for (const p of ["/api/earnings/week", "/api/research/AAPL/earnings-history", "/api/sizing/AAPL?conviction=3", "/api/portfolio/review-queue", "/api/bear-cases"]) assert.equal((await s.api(p)).status, 401, p);
    assert.equal((await s.api("/api/bear-cases/dry-run", { method: "POST", body: {} })).status, 401);
    const ann = await s.createMember("AnnE5");
    assert.equal((await s.api("/api/bear-cases/dry-run", { method: "POST", member: ann.cookie, body: {} })).status, 403);
    const rq = await s.api("/api/portfolio/review-queue", { member: ann.cookie });
    assert.equal(rq.status, 200); assert.ok(Array.isArray(rq.body.rows)); assert.equal(rq.body.links.coverage, "#/coverage");
    const sz = await s.api("/api/sizing/ZZZ?conviction=3", { member: ann.cookie });
    assert.equal(sz.status, 200); assert.equal(sz.body.advisory, true);
    assert.equal((await s.api("/api/sizing/bad%20sym", { member: ann.cookie })).status, 400);
    const bc = await s.api("/api/bear-cases", { member: ann.cookie });
    assert.equal(bc.status, 200); assert.ok(Array.isArray(bc.body.items));
  } finally { await s.stop(); }
});
