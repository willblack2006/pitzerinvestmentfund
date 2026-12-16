const express = require("express");
const { deadline } = require("../lib/deadline");
const adb = require("../lib/db");
const { requireSignedIn, requireTrader, logActivity } = require("../middleware/auth");
const { idempotent } = require("../lib/idempotency");
const trades = require("../lib/trades");
const rules = require("../lib/tradeRules");
const { fundChanged } = require("../lib/events");
const portfolio = require("../lib/portfolio");
const analytics = require("../lib/analytics");
const finnhub = require("../lib/sources/finnhub");
const { storedSignals, refreshSignals } = require("../lib/signals");
const ai = require("../lib/sources/openai");
const { latestPrices, histories, trHistories, basisOf, rangeCovering } = require("../lib/prices");
const { basesFor, PERIODS } = require("../lib/periods");
const { getSettings } = require("../lib/settings");
const benchmarks = require("../lib/benchmarks");
const { portfolioRisk } = require("../lib/portfolioRisk");
const { benchmarkFor } = require("../lib/prefs");
const { marketDate, marketDateDaysAgo } = require("../lib/metrics");
const A = require("../lib/attribution");
const { getRiskFree } = require("../lib/sources/fred");

const router = express.Router();

// ---- Live quotes (holdings page polls this during market hours) ----

const yahooSrc = require("../lib/sources/yahoo");
router.get("/quotes", async (req, res) => {
  const symbols = String(req.query.symbols || "").toUpperCase().split(",").map((x) => x.trim())
    .filter((x) => /^[A-Z0-9.\-^=]{1,12}$/.test(x)).slice(0, 150);
  if (!symbols.length) return res.status(400).json({ error: "Pass ?symbols=AAPL,MSFT" });
  try {
    const quotes = await yahooSrc.getQuotes([...symbols, "SPY"]);
    const spy = quotes.SPY;
    if (!symbols.includes("SPY")) delete quotes.SPY;
    res.json({ quotes, marketState: spy?.marketState || null, asOf: spy?.time || null, fetchedAt: new Date().toISOString() });
  } catch (e) {
    res.status(502).json({ error: `Live prices unavailable: ${e.message}` });
  }
});

// ---- Transactions ----

router.get("/transactions", async (req, res) => {
  res.json(await adb.many("SELECT * FROM transactions ORDER BY date DESC, id DESC"));
});

// Body -> a transaction. Garbage numbers become NaN (not 0), so validation names the field.
const num = (v) => (v === undefined || v === null || v === "" ? 0 : Number(v));
function txFromBody(b, member) {
  const type = b.type;
  return {
    date: b.date === undefined || b.date === "" ? marketDate() : String(b.date),
    type,
    symbol: String(b.symbol || "").toUpperCase().trim(),
    shares: num(b.shares),
    price: num(b.price),
    amount: num(b.amount),
    note: String(b.note || "").slice(0, 500),
    pitchId: b.pitchId ? Number(b.pitchId) : null,
    createdBy: member.name,
  };
}
const fail = (res, e) => res.status(e.status || 500).json({ error: e.message, ...(e.code ? { code: e.code } : {}), ...(e.reasons ? { reasons: e.reasons, canOverride: e.canOverride } : {}), ...(e.row ? { row: e.row } : {}) });
const overrideOf = (req) => (req.body?.override && typeof req.body.override === "object" ? req.body.override.reason : req.body?.overrideReason) || "";

// Effect of a trade without writing it: cash, shares, weight, sector, policy checks, pitch, gate.
router.post("/transactions/preview", requireTrader, async (req, res) => {
  try {
    const t = txFromBody(req.body || {}, req.member);
    const held = t.symbol ? (await adb.one("SELECT shares FROM positions WHERE symbol = ?", [t.symbol]))?.shares || 0 : 0;
    rules.validate(t, { held });
    const ctx = await trades.loadContext([t.symbol]);
    const preview = await trades.previewTrade(t, ctx);
    const pitch = await trades.findPitch(t);
    const reasons = trades.gateReasons(t, pitch, preview);
    res.json({ ...preview, pitch: t.type === "buy" ? pitch || { missing: true } : null, gate: { blocked: reasons.length > 0, reasons, canOverride: !!req.member.isAdmin } });
  } catch (e) { fail(res, e); }
});

router.post("/transactions", requireTrader, idempotent(), async (req, res) => {
  try {
    const t = txFromBody(req.body || {}, req.member);
    const overrides = [];
    const gated = t.type === "buy" || t.type === "sell";
    const gate = gated ? trades.makeGate({ ctx: await trades.loadContext([t.symbol]), isAdmin: req.member.isAdmin, overrideReason: overrideOf(req), log: (o) => overrides.push(o) }) : undefined;
    const saved = await portfolio.recordTransaction(t, { gate });
    const followed = await require("../lib/pitchLifecycle").afterTrade(saved, req.member);
    for (const o of overrides) await logActivity(req, "trade.override", { transactionId: saved.id, type: o.t.type, symbol: o.t.symbol, shares: o.t.shares, price: o.t.price, reason: o.reason, gate: o.reasons.map((r) => r.text) });
    await fundChanged(req, `transaction.${saved.type}`, { id: saved.id, symbol: saved.symbol, shares: saved.shares, price: saved.price, amount: saved.amount });
    portfolio.snapshot().catch(() => {}); // keep today's valuation current
    res.status(201).json(followed?.flipped ? { ...saved, pitchExecuted: followed.pitchId } : saved);
  } catch (e) { fail(res, e); }
});

router.delete("/transactions/:id", requireTrader, async (req, res) => {
  try {
    const t = await portfolio.deleteTransaction(Number(req.params.id));
    if (!t) return res.status(404).json({ error: "Transaction not found." });
    await fundChanged(req, "transaction.delete", { id: t.id, type: t.type, symbol: t.symbol, shares: t.shares, amount: t.amount });
    res.status(204).end();
  } catch (e) { fail(res, e); }
});

// ---- Paste import (TX4): date, type, symbol, shares, price, fees ----
// /import/preview parses and checks every row (including overselling, in order, against the current
// holdings); /import records them all in ONE database transaction, each through the same validation
// and pre-trade gate as a single entry, or none if any fails.
async function checkRows(text) {
  const rows = rules.parsePaste(text);
  const held = Object.fromEntries((await adb.many("SELECT symbol, shares FROM positions")).map((p) => [p.symbol, p.shares]));
  for (const r of rows) {
    if (!r.tx) continue;
    const t = r.tx;
    if (t.type === "buy") held[t.symbol] = (held[t.symbol] || 0) + t.shares;
    else if (t.type === "sell") {
      try { rules.validate(t, { held: held[t.symbol] || 0 }); held[t.symbol] -= t.shares; } catch (e) { r.errors.push(e.message); r.tx = null; }
    }
    if (r.tx && t.type === "buy" && !(await trades.findPitch(t))) r.warnings = [`No approved pitch for ${t.symbol}.`];
  }
  return rows;
}

router.post("/transactions/import/preview", requireTrader, async (req, res) => {
  try {
    const rows = await checkRows(req.body?.text);
    if (!rows.length) return res.status(400).json({ error: "Paste at least one row: date, type, symbol, shares, price, fees." });
    if (rows.length > 500) return res.status(400).json({ error: "Import up to 500 rows at a time." });
    res.json({ rows, valid: rows.filter((r) => r.tx).length, invalid: rows.filter((r) => !r.tx).length });
  } catch (e) { fail(res, e); }
});

router.post("/transactions/import", requireTrader, idempotent(), async (req, res) => {
  try {
    const rows = await checkRows(req.body?.text);
    if (!rows.length) return res.status(400).json({ error: "Nothing to import." });
    if (rows.length > 500) return res.status(400).json({ error: "Import up to 500 rows at a time." });
    const badRow = rows.find((r) => !r.tx);
    if (badRow) return res.status(400).json({ error: `Row ${badRow.line}: ${badRow.errors[0]}`, row: badRow.line });
    const list = rows.map((r) => ({ ...r.tx, createdBy: req.member.name }));
    const overrides = [];
    const ctx = await trades.loadContext(list.map((t) => t.symbol));
    const gate = trades.makeGate({ ctx, isAdmin: req.member.isAdmin, overrideReason: overrideOf(req), log: (o) => overrides.push(o) });
    const saved = await portfolio.recordMany(list, { gate });
    for (const x of saved) await require("../lib/pitchLifecycle").afterTrade(x, req.member);
    for (const o of overrides) await logActivity(req, "trade.override", { type: o.t.type, symbol: o.t.symbol, shares: o.t.shares, price: o.t.price, reason: o.reason, import: true, gate: o.reasons.map((r) => r.text) });
    await fundChanged(req, "transaction.import", { count: saved.length });
    portfolio.snapshot().catch(() => {});
    res.status(201).json({ count: saved.length, transactions: saved });
  } catch (e) { fail(res, e); }
});

router.get("/transactions/reconcile", requireTrader, async (req, res) => {
  try { res.json(await trades.reconcileCash()); } catch (e) { fail(res, e); }
});

// ---- Allocation & investment policy ----

router.get("/portfolio/allocation", deadline(), async (req, res) => {
  let benchmark;
  try { benchmark = await benchmarkFor(req); } catch (e) { return res.status(400).json({ error: e.message }); }
  res.json(await portfolio.allocation(benchmark));
});

// ---- Performance & risk ----

router.get("/portfolio/performance", deadline(), async (req, res) => {
  const s = await getSettings();
  // ?benchmark= lets a viewer compare against something else without changing the fund setting.
  let benchmark;
  try { benchmark = await benchmarkFor(req); } catch (e) { return res.status(400).json({ error: e.message }); }
  const positions = await adb.many("SELECT symbol, shares, totalCost, marketValue FROM positions");
  // Read-only: the valuation snapshot is written by the scheduler (and after a trade), never by a
  // GET, so a page view with a partial quote failure can't write a bad NAV row (N-11).
  const navHistory = await adb.many("SELECT date, totalValue, cash, netFlow, benchmarkClose FROM nav_history ORDER BY date");
  // The TWR benchmark has to reach back to the first snapshot (H5), so fetch whatever covers it.
  const firstSnap = navHistory.find((h) => h.totalValue > 0)?.date;
  const benchRange = rangeCovering(firstSnap, { min: "2y" });
  const [hist, benchLong, rf] = await Promise.all([
    trHistories(positions.map((p) => p.symbol)),
    benchmarks.series(benchmark, benchRange).catch(() => []),
    getRiskFree().catch(() => null),
  ]);
  const yearAgo = marketDateDaysAgo(366);
  const bench = benchLong.filter((p) => p.date >= yearAgo);

  // "Current holdings over the past year": what today's share counts would have been worth
  // each day, PLUS today's cash (B-05: one risk basis, the whole fund including cash, the same
  // as the Cockpit and the Risk page). Only dates where every covered holding has a price.
  const cash = Number(s.cash) || 0;
  const { series: portfolioSeries, covered: coveredSyms } = A.holdingsValueSeries(positions, hist, cash);
  const covered = positions.filter((p) => coveredSyms.includes(p.symbol));
  const risk = bench.length ? analytics.riskProfile(portfolioSeries, bench, null, rf) : null;

  // Contribution: each holding's dollar change from the series start to the series END date
  // (B-06: one end date for every holding, so a stale last bar can't skew it), over the fund's
  // starting value including cash. They add up to the fund's return (cash contributes 0).
  const startDate = risk?.start ?? portfolioSeries[0]?.date, endDate = risk?.end ?? portfolioSeries.at(-1)?.date;
  const startValue = portfolioSeries.find((p) => p.date === startDate)?.close;
  const contributions = A.contributionsBetween(covered, hist, { startDate, endDate, startValue });

  // Correlation of the largest holdings (top 12 by value) — concentration of risk.
  const top = [...positions].sort((a, b) => b.marketValue - a.marketValue).slice(0, 12).map((p) => p.symbol).filter((sym) => hist[sym]);
  const corr = analytics.correlationMatrix(Object.fromEntries(top.map((sym) => [sym, hist[sym]])));

  const realized = (await adb.one("SELECT COALESCE(SUM(realizedGain), 0) AS g FROM transactions WHERE type = 'sell'")).g;
  const dividends = (await adb.one("SELECT COALESCE(SUM(amount), 0) AS d FROM transactions WHERE type = 'dividend'")).d;

  res.json({
    benchmark: benchmarks.shortName(benchmark),
    benchmarkValue: benchmark,
    benchmarkLabel: benchmarks.label(benchmark),
    fundBenchmark: s.benchmark,
    holdingsCovered: covered.length,
    holdingsTotal: positions.length,
    // Basis for every risk number on this page (beta, volatility, drawdown, Sharpe, contributions,
    // correlation): the whole fund including cash, on today's holdings. Holdings and benchmark are
    // both total return (adjusted closes, dividends reinvested), so a split or dividend can't show
    // as a gap between them. `returns` is "raw" (with the symbols) when Yahoo had no adjusted
    // closes for a holding and its whole series stayed on plain closes.
    basis: { key: "fund_incl_cash", label: "Whole fund incl. cash, on today's holdings", cash, benchmark: "total return (dividends reinvested)", holdings: "total return (dividends reinvested)", returns: basisOf(hist).basis, rawSymbols: basisOf(hist).rawSymbols || [] },
    backtest: risk,
    contributions,
    correlation: corr,
    ledger: { twr: portfolio.twr(navHistory, benchLong), snapshots: navHistory.filter((h) => h.totalValue > 0).length, realizedGains: realized, dividends },
  });
});

// ---- Portfolio risk: risk contribution, loss measures, drawdown, stress scenarios ----

router.get("/portfolio/risk", async (req, res) => {
  try {
    const stored = await adb.many("SELECT symbol, shares, marketValue FROM positions");
    if (!stored.length) return res.json({ risk: null, reason: "No holdings yet." });
    const symbols = stored.map((p) => p.symbol);
    const [hist, live, spy, spyLong, growth] = await Promise.all([
      trHistories(symbols, "1y"),
      latestPrices(symbols).catch(() => ({})),
      yahooSrc.getChart("SPY", "1y", "1d").then(yahooSrc.totalReturn).catch(() => []),
      yahooSrc.getChart("SPY", "10y", "1d").then(yahooSrc.totalReturn).catch(() => null),
      yahooSrc.getChart("QQQ", "1y", "1d").then(yahooSrc.totalReturn).catch(() => null),
    ]);
    const values = Object.fromEntries(stored.map((p) => [p.symbol, live[p.symbol]?.price ? live[p.symbol].price * p.shares : p.marketValue]));
    const st = await getSettings();
    const risk = portfolioRisk({ histories: hist, spy, spyLong, growth, values, cash: st.cash || 0, limits: { maxPositionPct: st.maxPositionPct } });
    res.json({ risk, ...basisOf(hist), reason: risk ? null : "Not enough overlapping price history yet." });
  } catch (e) {
    res.status(502).json({ error: `Risk is unavailable: ${e.message}` });
  }
});

// ---- Time-frame starting prices for the Holdings table ----

// Every frame's base close for every holding in one response, from the 1-year daily
// histories the Performance page also uses (cached 6h), so switching frames on the page
// costs nothing after the first load.
router.get("/portfolio/period-bases", async (req, res) => {
  const symbols = (await adb.many("SELECT symbol FROM positions")).map((r) => r.symbol);
  const hist = await histories(symbols, "2y");
  const bySymbol = {};
  for (const s of symbols) bySymbol[s] = basesFor(hist[s]);
  const latest = Object.values(hist).map((h) => h?.at(-1)?.date).filter(Boolean).sort().at(-1) || null;
  // The close each frame is measured from (most holdings share it; a stock that didn't trade
  // that day falls back to its own earlier close).
  const starts = {};
  for (const p of PERIODS) {
    const counts = {};
    for (const b of Object.values(bySymbol)) if (b[p]) counts[b[p].date] = (counts[b[p].date] || 0) + 1;
    starts[p] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  }
  res.json({ latest, starts, bySymbol, missing: symbols.filter((s) => !hist[s]?.length) });
});

// ---- Earnings calendar for holdings + watchlist ----

router.get("/portfolio/earnings", async (req, res) => {
  const owned = (await adb.many("SELECT symbol FROM positions")).map((r) => r.symbol);
  const watched = (await adb.many("SELECT symbol FROM watchlist")).map((r) => r.symbol);
  const from = new Date().toISOString().slice(0, 10);
  const to = new Date(Date.now() + 45 * 864e5).toISOString().slice(0, 10);
  try {
    if (!finnhub.apiKey()) throw new Error("FINNHUB_API_KEY not configured");
    const cal = await finnhub.getEarningsCalendar([...new Set([...owned, ...watched])], from, to);
    const rows = cal
      .map((e) => ({ ...e, owned: owned.includes(e.symbol) }))
      .sort((a, b) => a.date.localeCompare(b.date));
    res.json({ from, to, events: rows });
  } catch (e) {
    res.json({ from, to, events: [], error: e.message });
  }
});

// ---- Price alerts ----

router.get("/price-alerts", async (req, res) => res.json(await adb.many("SELECT * FROM price_alerts ORDER BY symbol")));

router.post("/price-alerts", requireSignedIn, async (req, res) => {
  const { symbol, direction, price, note = "" } = req.body || {};
  const sym = String(symbol || "").toUpperCase().trim();
  if (!sym || !["above", "below"].includes(direction) || !(Number(price) > 0)) {
    return res.status(400).json({ error: "Alerts need a ticker, above/below and a positive price." });
  }
  res.status(201).json(await adb.one("INSERT INTO price_alerts (symbol, direction, price, note) VALUES (?, ?, ?, ?) RETURNING *", [sym, direction, Number(price), String(note).slice(0, 200)]));
});

router.delete("/price-alerts/:id", requireSignedIn, async (req, res) => {
  const info = await adb.run("DELETE FROM price_alerts WHERE id = ?", [req.params.id]);
  if (!info.changes) return res.status(404).json({ error: "Alert not found." });
  res.status(204).end();
});

// ---- Alerts feed: everything that needs the fund's attention, in one place ----

// Meeting brief: what moved since the last meeting, what's waiting on a decision, what's next.
router.get("/meeting-brief", async (req, res) => {
  const { movesSince } = require("../lib/meetingBrief");
  const since = /^\d{4}-\d{2}-\d{2}$/.test(req.query.since || "") ? req.query.since : require("../lib/pacific").ptDay(new Date(Date.now() - 7 * 864e5));
  const positions = await adb.many("SELECT symbol, shares FROM positions");
  const symbols = positions.map((p) => p.symbol);
  const [hist, quotes] = await Promise.all([histories(symbols, "1y"), latestPrices(symbols)]);
  const prices = Object.fromEntries(Object.entries(quotes).map(([s, q]) => [s, q.price]));
  const cash = Number((await require("../lib/settings").getSettings().catch(() => ({}))).cash) || 0;
  const moves = movesSince(hist, positions, since, prices, cash);
  // Whole fund including cash (cash held flat), the basis used for weights everywhere.
  const startTotal = moves.reduce((s, r) => s + (r.startValue || 0), 0) + cash;
  const endTotal = moves.reduce((s, r) => s + (r.value || 0), 0) + cash;
  let earnings = [];
  try {
    const to = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
    earnings = finnhub.apiKey() ? await finnhub.getEarningsCalendar(symbols, new Date().toISOString().slice(0, 10), to) : [];
  } catch { /* needs Finnhub */ }
  res.json({
    since,
    holdingsChangePct: startTotal ? endTotal / startTotal - 1 : null,
    basis: "nav",
    moves,
    voting: await adb.many("SELECT id, symbol, direction, author FROM pitches WHERE status = 'voting'"),
    awaitingExecution: await adb.many("SELECT id, symbol, direction, author, decidedAt FROM pitches WHERE status = 'approved'"),
    decidedSince: await adb.many("SELECT id, symbol, direction, status, decidedAt FROM pitches WHERE decidedAt >= ? ORDER BY decidedAt", [since]),
    earnings: earnings.sort((a, b) => a.date.localeCompare(b.date)),
  });
});

// Compact per-symbol signal badges for the Holdings table (reuses the background-computed
// signals cache, so this is cheap even for 30+ positions).
router.get("/signals", async (req, res) => {
  const stored = await storedSignals();
  const bySymbol = {};
  for (const s of stored) {
    bySymbol[s.symbol] = {
      badges: s.alerts.map((a) => ({ type: a.type, level: a.level, title: a.title })),
      crowdingScore: s.crowding && !s.crowding.error ? s.crowding.score : null,
    };
  }
  res.json({ bySymbol, computedAt: stored.length ? stored.map((s) => s.computedAt).sort().at(-1) : null });
});

router.get("/alerts", deadline(), async (req, res) => {
  const alerts = [];
  const positions = (await adb.many("SELECT symbol FROM positions")).map((r) => r.symbol);
  const watched = (await adb.many("SELECT symbol FROM watchlist")).map((r) => r.symbol);
  const priceAlerts = await adb.many("SELECT * FROM price_alerts");
  const notes = await adb.many("SELECT symbol, targetPrice, author FROM research_notes WHERE targetPrice IS NOT NULL");
  const prices = await latestPrices([...new Set([...priceAlerts.map((a) => a.symbol), ...notes.map((n) => n.symbol)])]);

  for (const a of priceAlerts) {
    const p = prices[a.symbol]?.price;
    if (p && ((a.direction === "above" && p >= a.price) || (a.direction === "below" && p <= a.price))) {
      alerts.push({ type: "price", level: "action", symbol: a.symbol, title: `${a.symbol} is ${a.direction} $${a.price}`, detail: `Now $${p.toFixed(2)}.${a.note ? ` ${a.note}` : ""}`, alertId: a.id });
    }
  }
  for (const n of notes) {
    const p = prices[n.symbol]?.price;
    if (!p) continue;
    const gap = n.targetPrice / p - 1;
    if (gap <= 0.05) {
      alerts.push({
        type: "target", level: gap <= 0 ? "action" : "watch", symbol: n.symbol,
        title: gap <= 0 ? `${n.symbol} reached the team's price target` : `${n.symbol} is within 5% of target`,
        detail: `Target $${n.targetPrice.toFixed(2)} vs price $${p.toFixed(2)} — revisit the thesis: trim, hold, or raise the target?`,
      });
    }
  }

  try {
    await require("../lib/tripwires").check();
    for (const t of await adb.many("SELECT * FROM tripwires WHERE status = 'tripped' ORDER BY trippedAt")) {
      alerts.push({ type: "tripwire", level: "action", symbol: t.symbol, title: `${t.symbol} tripwire: ${require("../lib/tripwires").describe(t)}`, detail: `${t.trippedDetail}${t.note ? ` Why we set it: ${t.note}` : ""} Decide whether to trim, sell or reset it.` });
    }
  } catch { /* best-effort */ }

  try {
    const alloc = await portfolio.allocation();
    for (const c of alloc.checks.filter((x) => x.level === "breach")) alerts.push({ type: "policy", level: "action", symbol: c.symbol, title: c.rule, detail: c.detail });
  } catch { /* allocation is best-effort */ }

  try {
    const from = new Date().toISOString().slice(0, 10), to = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
    const cal = finnhub.apiKey() ? await finnhub.getEarningsCalendar(positions, from, to) : [];
    for (const e of cal) {
      alerts.push({ type: "earnings", level: "watch", symbol: e.symbol, date: e.date, title: `${e.symbol} reports ${e.date}${e.hour === "bmo" ? " before the open" : e.hour === "amc" ? " after the close" : ""}`, detail: e.epsEstimate != null ? `Consensus EPS $${e.epsEstimate.toFixed(2)}. Assign someone to cover the call.` : "Assign someone to cover the call." });
    }
  } catch { /* needs Finnhub key */ }

  // Heavy per-holding signals (insider, short pressure, red flags, revisions, 10-K rewrites,
  // crowding, activist filings) are computed in the background by lib/signals.js; read the
  // stored results so this endpoint stays fast and never blocks other requests.
  const stored = await storedSignals();
  for (const s of stored) alerts.push(...s.alerts);
  const signalsAsOf = stored.length ? `${stored.map((s) => s.computedAt).sort()[0]}Z` : null;

  const voting = await adb.many("SELECT id, symbol, direction FROM pitches WHERE status = 'voting'");
  for (const p of voting) alerts.push({ type: "vote", level: "action", symbol: p.symbol, pitchId: p.id, title: `Vote open: ${p.direction} ${p.symbol}`, detail: "Members can cast their vote on the pitch page." });

  // One row per finding: the same alert can arrive from the stored signals and from a live check (or twice from a
  // rescanned filing), which made the page say "1 serious" in one place and "3 serious" in another.
  const seen = new Set();
  for (let i = alerts.length - 1; i >= 0; i--) {
    const a = alerts[i];
    const key = [a.type, a.symbol || "", a.alertId ?? "", a.pitchId ?? "", String(a.title || "").toLowerCase().replace(/\s+/g, " ")].join("|");
    if (seen.has(key)) alerts.splice(i, 1); else seen.add(key);
  }
  const order = { action: 0, watch: 1 };
  // Action first, then holdings before watchlist names, then grouped by ticker.
  const ownedSet = new Set(positions);
  alerts.sort((a, b) => order[a.level] - order[b.level]
    || (ownedSet.has(b.symbol) ? 1 : 0) - (ownedSet.has(a.symbol) ? 1 : 0)
    || (a.symbol || "").localeCompare(b.symbol || ""));
  // The one set of counts every screen shows (the bell, the Alerts headings, "N serious").
  const counts = { action: alerts.filter((a) => a.level === "action").length, watch: alerts.filter((a) => a.level === "watch").length, serious: alerts.filter((a) => a.type === "redflag" && a.level === "action").length };
  res.json({ alerts, counts, generatedAt: new Date().toISOString(), signalsAsOf, aiEnabled: ai.configured() });
});

// Manual "Refresh signals" (Alerts page). Short budget per call; the page calls it in a loop
// with the same `since` (when the click happened) until nothing remains.
router.post("/signals/refresh", requireSignedIn, async (req, res) => {
  const since = Number(req.body?.since);
  res.json(await refreshSignals({ budgetMs: 20000, since: Number.isFinite(since) && since > 0 ? Math.min(since, Date.now()) : null }));
});

module.exports = router;
