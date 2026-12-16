// Target weights, drift and suggested rebalance trades (E2, FD-1) and the cash / dividend / drift
// calendar (FD-5). Weights always come from lib/metrics (share of NAV INCLUDING cash, Cash as its own
// row); targets are percent of that same NAV. Pure functions first (unit-tested), then the I/O.
// Nothing here writes a trade: suggestions are a list, and recording one goes through the normal
// transaction form and its pre-trade gate (lib/trades.makeGate).
const adb = require("./db");
const M = require("./metrics");
const { sqlNow } = require("./db/time");

const CASH = "Cash";
const DAY = 864e5;
const round2 = (n) => Math.round(n * 100) / 100;
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);

// Validate a targets map { SYMBOL|Cash: percent|null }. null/"" removes a target. Total must be <= 100.
function cleanTargets(input = {}) {
  const set = {}, remove = [], errors = [];
  for (const [k, v] of Object.entries(input || {})) {
    const symbol = /^cash$/i.test(k) ? CASH : M.normSymbol(k);
    if (!/^[A-Z0-9-]{1,10}$/.test(symbol) && symbol !== CASH) { errors.push(`"${k}" isn't a ticker.`); continue; }
    if (v === null || v === "" || v === undefined) { remove.push(symbol); continue; }
    const n = Number(v);
    if (!isNum(n) || n < 0 || n > 100) { errors.push(`${symbol}: the target must be between 0 and 100 percent.`); continue; }
    set[symbol] = Math.round(n * 100) / 100;
  }
  return { set, remove, errors };
}

// Drift table: every holding, the Cash row, and any target on a name not held yet.
// rows: M.valuation rows (weight is a fraction); targets: { SYM: percent }.
function driftTable({ rows, cash, nav, targets = {} }) {
  const out = rows.map((r) => ({ symbol: r.symbol, value: r.value, price: r.price, shares: r.shares, weightPct: r.weight === null ? null : r.weight * 100 }));
  out.push({ symbol: CASH, isCash: true, value: cash, price: null, shares: null, weightPct: nav ? (cash / nav) * 100 : null });
  for (const s of Object.keys(targets)) if (!out.some((r) => r.symbol === s)) out.push({ symbol: s, value: 0, price: null, shares: 0, weightPct: 0, notHeld: true });
  return out.map((r) => {
    const t = targets[r.symbol];
    const targetPct = isNum(t) ? t : null;
    return { ...r, targetPct, driftPts: targetPct !== null && r.weightPct !== null ? r.weightPct - targetPct : null };
  });
}

// Whole-share trades that move holdings toward target, never spending below the cash reserve and
// never selling more than is held. Sells are counted as cash for the buys. Names without a price
// or inside the tolerance are listed in `skipped`, not guessed at.
function suggestTrades({ rows, cash, nav, targets = {}, prices = {}, minDriftPts = 0.5, minCashPct = null }) {
  const skipped = [];
  if (!(nav > 0)) return { trades: [], skipped, cashAfter: cash, reserve: 0, note: "NAV is not known." };
  const cashTarget = isNum(targets[CASH]) ? targets[CASH] : null;
  const floorPct = Math.max(cashTarget ?? 0, minCashPct ?? 0);
  const reserve = (floorPct / 100) * nav;
  const held = Object.fromEntries(rows.map((r) => [r.symbol, r]));
  const wants = [];
  for (const [symbol, t] of Object.entries(targets)) {
    if (symbol === CASH) continue;
    const r = held[symbol];
    const price = r?.price > 0 ? r.price : prices[symbol] > 0 ? prices[symbol] : null;
    const value = r?.value || 0;
    const drift = (value / nav) * 100 - t;
    if (price === null) { skipped.push({ symbol, reason: "No price available, so no share count can be suggested." }); continue; }
    if (Math.abs(drift) < minDriftPts) { skipped.push({ symbol, reason: `Within ${minDriftPts} points of target.` }); continue; }
    const diff = (t / 100) * nav - value; // dollars to buy (+) or sell (-)
    const shares = Math.floor(Math.abs(diff) / price + 1e-9);
    if (shares < 1) { skipped.push({ symbol, reason: "Less than one whole share away from target." }); continue; }
    wants.push({ symbol, side: diff > 0 ? "buy" : "sell", shares, price, value, targetPct: t, diff, heldShares: r?.shares || 0 });
  }
  const trades = [];
  let avail = cash - reserve;
  for (const w of wants.filter((x) => x.side === "sell")) {
    const n = Math.min(w.shares, Math.floor(w.heldShares + 1e-9));
    if (n < 1) continue;
    avail += n * w.price;
    trades.push({ ...w, shares: n, limited: n < w.shares ? "held" : null });
  }
  for (const w of wants.filter((x) => x.side === "buy").sort((a, b) => b.diff - a.diff)) {
    const n = Math.max(0, Math.min(w.shares, Math.floor(avail / w.price + 1e-9)));
    if (n < 1) { skipped.push({ symbol: w.symbol, reason: "Not enough cash above the reserve to buy a whole share." }); continue; }
    avail -= n * w.price;
    trades.push({ ...w, shares: n, limited: n < w.shares ? "cash" : null });
  }
  const out = trades.map((t) => {
    const delta = (t.side === "buy" ? 1 : -1) * t.shares * t.price;
    return { symbol: t.symbol, side: t.side, shares: t.shares, price: t.price, amount: round2(t.shares * t.price), targetPct: t.targetPct,
      weightBeforePct: (t.value / nav) * 100, weightAfterPct: ((t.value + delta) / nav) * 100, limited: t.limited };
  });
  const cashAfter = cash + out.reduce((s, t) => s + (t.side === "sell" ? t.amount : -t.amount), 0);
  return { trades: out, skipped, cashAfter: round2(cashAfter), cashAfterPct: (cashAfter / nav) * 100, reservePct: floorPct, reserve: round2(reserve) };
}

// ---- FD-5: cash / dividend / drift calendar ----
// events: [{ date, symbol, amount, kind: "pay"|"ex", dateKind, exDate }]. Prices are held at today's
// values (no forecast). A dividend whose ex-date is still ahead is inside today's price: when it
// is paid the stock gives that value up and cash gains it, so NAV stays flat and only the mix moves.
// One whose ex-date has passed (logged in the ledger, owed but not booked) is already out of the
// price and not in cash, so its payment raises cash and NAV. Price-driven drift is shown as "trip
// prices" instead of dates.
function projectCalendar({ nav, cash, rows, targets = {}, events = [], thresholdPts = 2, horizonDays = 90, today }) {
  const end = addDays(today, horizonDays);
  const evs = events.filter((e) => e.date >= today && e.date <= end && isNum(e.amount) && e.amount > 0).sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol));
  const cut = {}; // value moved out of a holding's price into cash, per symbol
  const driftAt = (navAt, cashAt) => {
    const over = [];
    for (const [symbol, t] of Object.entries(targets)) {
      const v = symbol === CASH ? cashAt : (rows.find((r) => r.symbol === symbol)?.value ?? 0) - (cut[symbol] || 0);
      const d = navAt > 0 ? (v / navAt) * 100 - t : null;
      if (d !== null && Math.abs(d) >= thresholdPts) over.push({ symbol, driftPts: d });
    }
    return over;
  };
  const days = [];
  let cum = 0, owedPaid = 0, wasOver = new Set(driftAt(nav, cash).map((o) => o.symbol));
  days.push({ date: today, cash, nav, cashPct: nav ? (cash / nav) * 100 : null, events: [], over: [...wasOver].length ? driftAt(nav, cash) : [], newlyOver: [] });
  for (const date of [...new Set(evs.map((e) => e.date))]) {
    const todays = evs.filter((e) => e.date === date);
    for (const e of todays) {
      cum += e.amount;
      const inPrice = e.exDate ? e.exDate > today : e.kind === "ex";
      if (inPrice) cut[e.symbol] = (cut[e.symbol] || 0) + e.amount;
      else owedPaid += e.amount;
    }
    const cashAt = cash + cum, navAt = nav + owedPaid;
    const over = driftAt(navAt, cashAt);
    const now = new Set(over.map((o) => o.symbol));
    days.push({ date, cash: round2(cashAt), nav: round2(navAt), cashPct: (cashAt / navAt) * 100, events: todays, over, newlyOver: over.filter((o) => !wasOver.has(o.symbol)) });
    wasOver = now;
  }
  const tripPrices = rows.filter((r) => isNum(targets[r.symbol]) && r.shares > 0 && r.price > 0).map((r) => {
    const t = targets[r.symbol], others = nav - r.value;
    const solve = (wPct) => { const w = wPct / 100; return w > 0 && w < 1 ? (w * others / (1 - w)) / r.shares : null; };
    const up = solve(t + thresholdPts), down = solve(t - thresholdPts);
    return { symbol: r.symbol, price: r.price, upPrice: up, upMovePct: up ? (up / r.price - 1) * 100 : null, downPrice: down, downMovePct: down ? (down / r.price - 1) * 100 : null };
  });
  return { thresholdPts, horizonDays, start: today, end, days, tripPrices, totalExpected: round2(cum), eventCount: evs.length };
}

// ---- I/O ----

async function getTargets() {
  const rows = await adb.many("SELECT symbol, target_pct, updated_by, updated_at FROM target_weights ORDER BY symbol");
  return { targets: Object.fromEntries(rows.map((r) => [r.symbol, r.target_pct])), rows };
}

// Upsert/remove targets in one go. Rejects a total above 100% (the rest is simply unallocated).
async function saveTargets(input, by = "") {
  const { set, remove, errors } = cleanTargets(input);
  if (errors.length) throw Object.assign(new Error(errors.join(" ")), { status: 400 });
  const cur = (await getTargets()).targets;
  const next = { ...cur, ...set };
  for (const s of remove) delete next[s];
  const total = Object.values(next).reduce((a, b) => a + b, 0);
  if (total > 100 + 1e-9) throw Object.assign(new Error(`Targets add up to ${round2(total)}%. They can't exceed 100% of NAV (cash included).`), { status: 400 });
  const stamp = sqlNow();
  await adb.tx(async (q) => {
    for (const s of remove) await q.run("DELETE FROM target_weights WHERE symbol = ?", [s]);
    for (const [s, p] of Object.entries(set)) {
      await q.run("INSERT INTO target_weights (symbol, target_pct, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (symbol) DO UPDATE SET target_pct = excluded.target_pct, updated_by = excluded.updated_by, updated_at = excluded.updated_at", [s, p, by, stamp]);
    }
  });
  return { set, removed: remove, total: round2(total) };
}

async function overview({ minDriftPts = 0.5 } = {}) {
  const { currentValuation } = require("./portfolio");
  const { latestPrices } = require("./prices");
  const trades = require("./trades");
  const { rows: stored, settings, v } = await currentValuation();
  const { targets, rows: targetRows } = await getTargets();
  const missingPrices = Object.keys(targets).filter((s) => s !== CASH && !v.rows.some((r) => r.symbol === s));
  const prices = {};
  if (missingPrices.length) { const q = await latestPrices(missingPrices).catch(() => ({})); for (const s of missingPrices) if (q[s]?.price > 0) prices[s] = q[s].price; }
  const table = driftTable({ rows: v.rows, cash: v.cash, nav: v.nav, targets });
  const sug = suggestTrades({ rows: v.rows, cash: v.cash, nav: v.nav, targets, prices, minDriftPts, minCashPct: settings.minCashPct ?? null });
  // Gate status per suggestion (same checks the transaction form runs; each trade alone against today's fund).
  let gate = {};
  if (sug.trades.length) {
    const ctx = await trades.loadContext(sug.trades.map((t) => t.symbol));
    const date = M.marketDate();
    for (const t of sug.trades) {
      const tx = { type: t.side, symbol: t.symbol, shares: t.shares, price: t.price, amount: 0, date };
      try {
        const [pitch, preview] = await Promise.all([trades.findPitch(tx), trades.previewTrade(tx, ctx)]);
        const reasons = trades.gateReasons(tx, pitch, preview);
        gate[t.symbol] = { blocked: reasons.length > 0, reasons: reasons.map((r) => r.text) };
      } catch (e) { gate[t.symbol] = { blocked: null, reasons: [`Could not check the gate: ${e.message}`] }; }
    }
  }
  const total = Object.values(targets).reduce((a, b) => a + b, 0);
  return {
    nav: v.nav, cash: v.cash, asOf: v.asOf, coverage: v.coverage, minDriftPts,
    hasTargets: Object.keys(targets).length > 0, targetTotalPct: round2(total), unallocatedPct: round2(100 - total),
    updatedAt: targetRows.map((r) => r.updated_at).sort().at(-1) || null, updatedBy: targetRows.at(-1)?.updated_by || null,
    rows: table, suggestions: sug.trades.map((t) => ({ ...t, gate: gate[t.symbol] || null })), skipped: sug.skipped,
    cashAfter: sug.cashAfter, cashAfterPct: sug.cashAfterPct ?? null, reservePct: sug.reservePct ?? 0,
    unsetCount: v.rows.filter((r) => !isNum(targets[r.symbol])).length,
    notes: ["Suggestions are whole shares at the latest price, before fees. Nothing is placed: record a trade from the Transactions page, which runs the pre-trade gate (policy limits and an approved pitch for buys).", "Each gate result checks that trade alone against today's fund."],
  };
}

async function upcomingDividends(today) {
  const events = [];
  const sources = [];
  const rows = await adb.many("SELECT symbol, exDate, payDate, amount, status FROM dividends WHERE status = 'expected'");
  for (const r of rows) {
    const date = r.payDate || r.exDate;
    if (date >= today) events.push({ date, symbol: r.symbol, amount: r.amount, kind: "pay", dateKind: r.payDate ? "pay date" : "ex-date (pay date unknown)", exDate: r.exDate });
  }
  if (rows.length) sources.push("dividends owed (ledger log)");
  let unavailable = null;
  try {
    const dividends = require("./dividends");
    const ov = await Promise.race([dividends.overview(today), new Promise((_, rej) => setTimeout(() => rej(new Error("timed out")), 5000))]);
    for (const u of ov.upcoming) {
      if (u.kind !== "ex" || !(u.estAmount > 0)) continue;
      const date = u.payDate && u.payDate >= today ? u.payDate : u.date;
      if (events.some((e) => e.symbol === u.symbol && (e.exDate === u.date))) continue;
      events.push({ date, symbol: u.symbol, amount: round2(u.estAmount), kind: "ex", dateKind: u.payDate ? "pay date (estimated amount)" : "ex-date (pay date unknown, amount estimated)", exDate: u.date });
    }
    sources.push("declared ex-dates (Yahoo), last payment per share x shares held");
  } catch (e) { unavailable = `Declared future dividends unavailable: ${e.message}`; }
  return { events, sources, unavailable };
}

async function calendar({ thresholdPts = 2, horizonDays = 90 } = {}) {
  const { currentValuation } = require("./portfolio");
  const { v, settings } = await currentValuation();
  const { targets } = await getTargets();
  const today = M.marketDate();
  const div = await upcomingDividends(today);
  const cal = projectCalendar({ nav: v.nav, cash: v.cash, rows: v.rows, targets, events: div.events, thresholdPts, horizonDays, today });
  return { ...cal, hasTargets: Object.keys(targets).length > 0, minCashPct: settings.minCashPct ?? null, dividendSources: div.sources, dividendNote: div.unavailable,
    notes: ["Only dividends are projected. Outflows (new buys, withdrawals) and price moves are not forecast; trip prices show what price move would cross the drift threshold on its own."] };
}

module.exports = { CASH, cleanTargets, driftTable, suggestTrades, projectCalendar, getTargets, saveTargets, overview, calendar, upcomingDividends };
