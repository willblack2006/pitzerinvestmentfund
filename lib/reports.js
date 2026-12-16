// Reporting (E1: FD-29 fund report, FD-30 position one-pager, FD-31 semester/annual pack).
// Every number comes from the shared cores: valuation/weights/gain from lib/metrics (cash is a row,
// weights are shares of NAV including cash), return from portfolio.twr over the NAV ledger, Sharpe from
// lib/metrics/risk against FRED DTB3. Nothing here recomputes them a second way. Missing data is null
// plus a plain-language `missing` note, never a made-up figure.
const adb = require("./db");
const M = require("./metrics");
const { sharpe, stdev, spacing } = require("./metrics/risk");
const portfolio = require("./portfolio");
const benchmarks = require("./benchmarks");
const { getSettings } = require("./settings");
const { getRiskFree } = require("./sources/fred");

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MIN_RISK_DAYS = 20; // under this many daily returns Sharpe and volatility are not meaningful

// Period from ?from=&to=. Default: the last 90 days ending today (New York date).
function parsePeriod({ from, to } = {}) {
  const end = DATE.test(String(to || "")) ? String(to) : M.marketDate();
  const start = DATE.test(String(from || "")) ? String(from) : M.marketDateDaysAgo(90, Date.parse(`${end}T12:00:00Z`));
  if (start > end) throw Object.assign(new Error("The start date is after the end date."), { status: 400 });
  return { from: start, to: end };
}

const within = (d, { from, to }) => !!d && String(d).slice(0, 10) >= from && String(d).slice(0, 10) <= to;
const tryOr = async (fn, fallback) => { try { return await fn(); } catch { return fallback; } };
// Like tryOr, but gives up after `ms` (a hung data source must not hang the whole report). The late result is dropped.
const REPORT_STEP_MS = () => { const n = parseInt(process.env.REPORT_STEP_MS, 10); return n > 0 ? n : 10000; };
const capped = (fn, fallback, ms = REPORT_STEP_MS()) => new Promise((resolve) => {
  const t = setTimeout(() => resolve(fallback), ms);
  Promise.resolve().then(fn).then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(fallback); });
});

async function performance(period, settings) {
  const all = await adb.many("SELECT date, totalValue, cash, netFlow, benchmarkClose FROM nav_history ORDER BY date");
  const inPeriod = all.filter((h) => within(h.date, period));
  const baseline = [...all].reverse().find((h) => h.date < period.from);
  const rows = baseline ? [baseline, ...inPeriod] : inPeriod;
  const out = { benchmark: settings.benchmark, benchmarkLabel: benchmarks.label(settings.benchmark), snapshots: inPeriod.length, start: null, end: null,
    totalReturn: null, benchReturn: null, excess: null, sharpe: null, volatility: null, maxDrawdown: null, days: 0, missing: [] };
  if (rows.length < 2) { out.missing.push("Fewer than two valuation snapshots in this period, so no return can be computed."); return out; }
  const bench = await capped(() => benchmarks.series(settings.benchmark, require("./prices").rangeCovering(rows[0].date, { min: "5y" })), []);
  const t = portfolio.twr(rows, bench);
  if (!t) { out.missing.push("Fewer than two valuation snapshots in this period, so no return can be computed."); return out; }
  out.start = t.series[0].date; out.end = t.series.at(-1).date;
  out.totalReturn = t.totalReturn;
  out.benchReturn = t.benchReturn;
  if (t.benchReturn === null) out.missing.push("No benchmark prices for this period, so there is no comparison.");
  else out.excess = t.totalReturn - t.benchReturn;
  const idx = t.series.map((p) => p.index);
  const rets = [], dates = [];
  for (let i = 1; i < idx.length; i++) { rets.push(idx[i] / idx[i - 1] - 1); dates.push(t.series[i].date); }
  // Snapshots aren't guaranteed daily: annualize by their actual spacing, and count trading days
  // covered (not snapshot intervals) as `days`.
  const sp = spacing(t.series.map((p) => p.date));
  out.days = sp.tradingDays;
  out.returns = rets.length;
  out.periodsPerYear = sp.periodsPerYear;
  let peak = -Infinity, dd = 0;
  for (const v of idx) { peak = Math.max(peak, v); dd = Math.min(dd, v / peak - 1); }
  out.maxDrawdown = dd;
  if (rets.length >= MIN_RISK_DAYS) {
    const rf = await capped(() => getRiskFree(), null);
    const sh = sharpe(rets, { dates, rf, gaps: sp.gaps, periodsPerYear: sp.periodsPerYear });
    out.sharpe = sh.value; out.rf = sh.rf; out.rfSource = sh.rfSource;
    out.volatility = stdev(rets) * Math.sqrt(sp.periodsPerYear);
  } else out.missing.push(`Only ${rets.length} returns between snapshots in this period (need ${MIN_RISK_DAYS}), so Sharpe and volatility are not shown.`);
  return out;
}

async function holdingsBlock() {
  const { rows, settings, v } = await portfolio.currentValuation();
  const byId = new Map(rows.map((r) => [r.symbol, r]));
  const lines = v.rows.map((r) => ({
    symbol: r.symbol, shares: r.shares, price: r.price, value: r.value, weight: r.weight, totalCost: r.totalCost,
    gain: r.totalCost > 0 ? r.value - r.totalCost : null, gainPct: r.gainPct, priceSource: r.priceSource, asOf: r.asOf, stale: r.stale,
    name: byId.get(r.symbol)?.name || null,
  })).sort((a, b) => b.value - a.value);
  return { settings, v, rows: lines, cash: M.cashRow(v), nav: v.nav, invested: v.invested, coverage: v.coverage, asOf: v.asOf };
}

async function periodTransactions(period) {
  return adb.many("SELECT id, date, type, symbol, shares, price, amount, realizedGain, note, pitchId FROM transactions WHERE date >= ? AND date <= ? ORDER BY date, id", [period.from, period.to]);
}
async function periodPitches(period) {
  const rows = await adb.many("SELECT id, symbol, direction, title, author, status, sizePct, priceAtPitch, createdAt, decidedAt FROM pitches ORDER BY COALESCE(decidedAt, createdAt)");
  return rows.filter((p) => within(p.createdAt, period) || within(p.decidedAt, period));
}

async function fundReport(query = {}) {
  const period = parsePeriod(query);
  const h = await holdingsBlock();
  const [perf, transactions, pitches] = await Promise.all([performance(period, h.settings), periodTransactions(period), periodPitches(period)]);
  const top = h.rows[0] || null;
  const dividends = transactions.filter((t) => t.type === "dividend").reduce((s, t) => s + (t.amount || 0), 0);
  const realized = transactions.filter((t) => t.type === "sell").reduce((s, t) => s + (t.realizedGain || 0), 0);
  return {
    kind: "fund", period, generatedAt: new Date().toISOString(),
    holdings: { rows: h.rows, cash: h.cash, nav: h.nav, invested: h.invested, coverage: h.coverage, pricesAsOf: h.asOf,
      note: "Holdings and weights are as of the latest prices (today), not the end of the period." },
    performance: perf,
    risk: { sharpe: perf.sharpe, volatility: perf.volatility, maxDrawdown: perf.maxDrawdown, rf: perf.rf ?? null, rfSource: perf.rfSource ?? null,
      largestPosition: top ? { symbol: top.symbol, weight: top.weight } : null, cashWeight: h.cash.weight, positions: h.rows.length,
      maxPositionPct: h.settings.maxPositionPct ?? null },
    transactions: { rows: transactions, dividends, realizedGains: realized },
    pitches: { rows: pitches },
  };
}

// ---- One-pager ----

let uniCache = { at: 0, map: null };
async function universeMap() {
  if (uniCache.map && Date.now() - uniCache.at < 60 * 1000) return uniCache;
  const { runScreen } = require("./data/screen");
  const { canExpose } = require("./data/license");
  const out = await capped(() => runScreen({ filters: [], limit: 100000, universe: "all", keep: (r) => canExpose(r, "members") }), { rows: [], as_of: null });
  uniCache = { at: Date.now(), map: new Map(out.rows.map((r) => [r.symbol, r])), asOf: out.as_of };
  return uniCache;
}

const STAT_KEYS = ["marketCap", "pe", "forwardPe", "ps", "pb", "pFcf", "dividendYield", "epsGrowthNextYear", "salesGrowth5y", "roe", "operatingMargin", "profitMargin", "debtToEquity", "earningsDate"];

async function onePager(symbol, { holdings = null, universe = null } = {}) {
  const sym = String(symbol).toUpperCase();
  const h = holdings || (await holdingsBlock());
  const uni = universe || (await universeMap());
  const pos = h.rows.find((r) => r.symbol === sym) || null;
  const { field } = require("./data/fields");
  const row = uni.map?.get(sym) || null;
  const stats = row ? STAT_KEYS.filter((k) => row[k] !== null && row[k] !== undefined && row[k] !== "").map((k) => ({ key: k, label: field(k)?.label || k, unit: field(k)?.unit || "text", value: row[k] })) : [];

  const pitch = await tryOr(() => require("./thesis/metrics").latestPitch(sym), null);
  const note = await tryOr(() => adb.one("SELECT thesis, targetPrice, priceAtThesis, thesisStatus, updatedAt FROM research_notes WHERE symbol = ?", [sym]), null);
  const thesis = await capped(() => require("./thesis/evaluate").summarize(sym, { price: pos?.price ?? row?.price ?? null }), null);
  const price = pos?.price ?? row?.price ?? null;
  const base = Number(pitch?.basePrice) > 0 ? Number(pitch.basePrice) : null;
  const trades = await adb.many("SELECT date, type, shares, price, amount, realizedGain FROM transactions WHERE symbol = ? ORDER BY date DESC, id DESC LIMIT 8", [sym]);
  const realized = trades.length ? (await adb.one("SELECT COALESCE(SUM(realizedGain), 0) AS g FROM transactions WHERE symbol = ? AND type = 'sell'", [sym])).g : null;
  const notes = await tryOr(() => adb.many("SELECT body, pageTitle, updatedAt FROM notes WHERE symbol = ? AND visibility = 'club' ORDER BY pinned DESC, updatedAt DESC LIMIT 4", [sym]), []);
  const latest = await capped(() => require("./data/tickerLatest").tickerLatest(sym), { events: [], briefs: [], headlines: [], insiders: [] });

  const missing = [];
  if (!pos) missing.push("The fund does not hold this stock, so there is no position or P&L.");
  if (!stats.length) missing.push("No stored market data for this ticker (the screener snapshot has not covered it).");
  if (!pitch && !note?.thesis) missing.push("No pitch or thesis on file.");
  return {
    kind: "position", symbol: sym, generatedAt: new Date().toISOString(),
    name: row?.name || pos?.name || null, sector: row?.sector || null, industry: row?.industry || null,
    position: pos && { shares: pos.shares, price: pos.price, value: pos.value, weight: pos.weight, totalCost: pos.totalCost, avgCost: pos.shares && pos.totalCost ? pos.totalCost / pos.shares : null,
      gain: pos.gain, gainPct: pos.gainPct, priceSource: pos.priceSource, asOf: pos.asOf, stale: pos.stale, realizedGain: realized },
    pitch: pitch && { id: pitch.id, title: pitch.title, status: pitch.status, direction: pitch.direction, author: pitch.author, thesis: pitch.thesis, catalysts: pitch.catalysts, risks: pitch.risks, valuation: pitch.valuation,
      bullPrice: pitch.bullPrice, basePrice: pitch.basePrice, bearPrice: pitch.bearPrice, priceAtPitch: pitch.priceAtPitch, createdAt: pitch.createdAt, decidedAt: pitch.decidedAt },
    thesis: { text: note?.thesis || null, targetPrice: note?.targetPrice ?? null, status: thesis?.status || note?.thesisStatus || null, updatedAt: note?.updatedAt || null },
    valuation: { price, baseUpside: base && price ? base / price - 1 : null, stats, source: row ? "Finviz universe snapshot" : null, asOf: row?.as_of || uni.asOf || null },
    trades, notes, news: { headlines: (latest.headlines || []).slice(0, 5), briefs: latest.briefs || [], events: (latest.events || []).slice(0, 5) },
    missing,
  };
}

// ---- Pack ----

const PACK_CONCURRENCY = 6;
const PACK_ONEPAGER_MS = () => { const n = parseInt(process.env.PACK_ONEPAGER_MS, 10); return n > 0 ? n : 20000; };
function stubOnePager(sym, h) {
  const pos = h.rows.find((r) => r.symbol === sym) || null;
  return { kind: "position", symbol: sym, generatedAt: new Date().toISOString(), name: pos?.name || null, sector: null, industry: null,
    position: pos && { shares: pos.shares, price: pos.price, value: pos.value, weight: pos.weight, totalCost: pos.totalCost, avgCost: pos.shares && pos.totalCost ? pos.totalCost / pos.shares : null,
      gain: pos.gain, gainPct: pos.gainPct, priceSource: pos.priceSource, asOf: pos.asOf, stale: pos.stale, realizedGain: null },
    pitch: null, thesis: { text: null, targetPrice: null, status: null, updatedAt: null },
    valuation: { price: pos?.price ?? null, baseUpside: null, stats: [], source: null, asOf: null }, trades: [], notes: [], news: { headlines: [], briefs: [], events: [] },
    missing: ["This one-pager took too long to build, so only the position is shown. Reload the pack to try again."] };
}

async function pack(query = {}) {
  const report = await fundReport(query);
  const holdings = await holdingsBlock();
  const universe = await universeMap();
  // A few at a time (one hung holding used to hold up all of them); a one-pager that runs long becomes a stub.
  const onePagers = new Array(holdings.rows.length);
  let next = 0;
  const worker = async () => {
    while (next < holdings.rows.length) {
      const i = next++;
      const sym = holdings.rows[i].symbol;
      onePagers[i] = await capped(() => onePager(sym, { holdings, universe }), stubOnePager(sym, holdings), PACK_ONEPAGER_MS());
    }
  };
  await Promise.all(Array.from({ length: Math.min(PACK_CONCURRENCY, holdings.rows.length) }, worker));
  return { kind: "pack", period: report.period, generatedAt: report.generatedAt, report, onePagers,
    trades: report.transactions.rows.filter((t) => t.type === "buy" || t.type === "sell"), pitches: report.pitches.rows };
}

// ---- CSV ----

// A text cell starting with = + - @ would run as a formula in a spreadsheet: prefix an apostrophe.
function cell(v) {
  if (v === null || v === undefined) return "";
  let s = typeof v === "number" ? String(v) : String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const line = (...cols) => cols.map(cell).join(",");

function fundCsv(r) {
  const p = r.performance;
  const out = [line("Pitzer Investment Fund report"), line("Period", `${r.period.from} to ${r.period.to}`), line("Generated", r.generatedAt), "",
    line("Performance"), line("Metric", "Value"),
    line("Fund return (time-weighted)", p.totalReturn), line(`Benchmark return (${p.benchmarkLabel})`, p.benchReturn), line("Excess return", p.excess),
    line("Sharpe (vs 3-month T-bill)", p.sharpe), line("Volatility (annualised)", p.volatility), line("Max drawdown", p.maxDrawdown),
    ...p.missing.map((m) => line("Note", m)), "",
    line("Holdings (as of latest prices)"), line("Symbol", "Shares", "Price", "Value", "Weight of NAV", "Total cost", "Gain", "Gain %", "Price source", "As of"),
    ...r.holdings.rows.map((h) => line(h.symbol, h.shares, h.price, h.value, h.weight, h.totalCost, h.gain, h.gainPct, h.priceSource, h.asOf)),
    line("Cash", "", "", r.holdings.cash.value, r.holdings.cash.weight), line("NAV", "", "", r.holdings.nav, 1), "",
    line("Transactions"), line("Date", "Type", "Symbol", "Shares", "Price", "Amount", "Realized gain", "Note"),
    ...r.transactions.rows.map((t) => line(t.date, t.type, t.symbol, t.shares, t.price, t.amount, t.realizedGain, t.note)), "",
    line("Pitches"), line("Id", "Symbol", "Direction", "Title", "Status", "Author", "Created", "Decided"),
    ...r.pitches.rows.map((x) => line(x.id, x.symbol, x.direction, x.title, x.status, x.author, x.createdAt, x.decidedAt))];
  return out.join("\r\n") + "\r\n";
}

module.exports = { capped, stubOnePager, parsePeriod, fundReport, onePager, pack, fundCsv, cell };
