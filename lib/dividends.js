// Dividend tracking. The fund's holdings were reconciled with Schwab on TRACKING_START, so
// from that date the share count on every ex-dividend date is known (today's positions with the
// ledger's later buys/sells undone) and the dividend owed is exact (shares × declared amount). Earlier dividends can't be rebuilt without Schwab's
// history (share counts on past dates are unknown), so they aren't estimated.
// Pure helpers first (unit-tested), then the I/O that uses them.
const adb = require("./db");
const yahoo = require("./sources/yahoo");
const { recordTransaction } = require("./portfolio");

const TRACKING_START = "2026-10-08"; // holdings matched Schwab's statement this day (see AGENT_NOTES.md)

const DAY = 864e5;
const isoDaysAgo = (today, n) => new Date(Date.parse(`${today}T12:00:00Z`) - n * DAY).toISOString().slice(0, 10);

// Annual dividend per share: the company's declared forward rate when Yahoo has one,
// otherwise (ETFs, irregular payers) the sum of the last 12 months of payments.
function annualRate({ declaredRate, events = [], today }) {
  if (Number.isFinite(declaredRate) && declaredRate > 0) return { rate: declaredRate, basis: "declared" };
  const yearAgo = isoDaysAgo(today, 365);
  const trailing = events.filter((e) => e.exDate > yearAgo && e.exDate <= today).reduce((s, e) => s + e.amount, 0);
  return trailing > 0 ? { rate: trailing, basis: "trailing 12 months" } : { rate: 0, basis: null };
}

// Payments per year from the average spacing of the last 5 ex-dates, so a quarterly payer
// reads 4 even when a 365-day window catches only 3 of its dates, or its dates are uneven
// (Walmart: Mar, May, Aug, Dec).
function paymentsPerYear(events = [], today) {
  const past = events.filter((e) => e.exDate <= today).slice(-5);
  if (past.length < 2) return past.length;
  const spanDays = (Date.parse(past.at(-1).exDate) - Date.parse(past[0].exDate)) / DAY;
  return Math.max(1, Math.min(12, Math.round((365 * (past.length - 1)) / spanDays)));
}

// Ex-dates on or after `since` and on or before `today` that aren't logged yet.
function newExDates(events = [], { since, today, logged = new Set() }) {
  return events.filter((e) => e.exDate >= since && e.exDate <= today && !logged.has(e.exDate));
}

// ---- I/O ----

async function infoFor(symbol, today) {
  const [eventsR, summaryR] = await Promise.allSettled([yahoo.getDividendEvents(symbol), yahoo.getQuoteSummary(symbol)]);
  const events = eventsR.status === "fulfilled" ? eventsR.value : [];
  const q = summaryR.status === "fulfilled" ? summaryR.value : {};
  const sd = q.summaryDetail || {}, ce = q.calendarEvents || {};
  const { rate, basis } = annualRate({ declaredRate: sd.dividendRate?.raw, events, today });
  return {
    symbol, events, rate, basis,
    perYear: paymentsPerYear(events, today),
    lastPerShare: events.filter((e) => e.exDate <= today).at(-1)?.amount ?? null,
    // Yahoo's calendar holds the latest declared (or next expected) ex-date and pay date.
    exDate: ce.exDividendDate?.fmt || sd.exDividendDate?.fmt || null,
    payDate: ce.dividendDate?.fmt || null,
    price: Number.isFinite(sd.previousClose?.raw) ? sd.previousClose.raw : null,
  };
}

async function allInfo(positions, today) {
  const out = {};
  const queue = positions.map((p) => p.symbol);
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length) { const s = queue.shift(); out[s] = await infoFor(s, today); }
  }));
  return out;
}

const today = () => require("./metrics").marketDate(); // New York market date (the ledger rejects dates after it)

// Shares held at the open of `exDate` (the ones that earn the dividend), backed out of today's
// positions by undoing every buy/sell dated on or after it. Works for holdings that predate the
// ledger (seeded positions) and for names sold since.
function sharesOnExDate({ current = 0, trades = [], exDate }) {
  let n = current;
  for (const t of trades) if (t.date >= exDate) n += t.type === "sell" ? t.shares : t.type === "buy" ? -t.shares : 0;
  return Math.abs(n) < 1e-9 ? 0 : n;
}

// Log a row for every ex-date since tracking started that isn't recorded yet (scheduler, daily).
// Covers every symbol held at any point since TRACKING_START, sold ones included, at the share
// count held on each ex-date (C4).
async function syncDividends(day = today()) {
  const positions = await adb.many("SELECT symbol, shares FROM positions");
  const trades = await adb.many("SELECT symbol, date, type, shares FROM transactions WHERE type IN ('buy','sell') AND date >= ? ORDER BY date, id", [TRACKING_START]);
  const current = Object.fromEntries(positions.map((p) => [p.symbol, p.shares || 0]));
  const symbols = [...new Set([...positions.map((p) => p.symbol), ...trades.map((t) => t.symbol)])].filter(Boolean);
  const info = await allInfo(symbols.map((symbol) => ({ symbol })), day);
  let added = 0;
  for (const symbol of symbols) {
    const i = info[symbol];
    const mine = trades.filter((t) => t.symbol === symbol);
    const logged = new Set((await adb.many("SELECT exDate FROM dividends WHERE symbol = ?", [symbol])).map((r) => r.exDate));
    for (const e of newExDates(i.events, { since: TRACKING_START, today: day, logged })) {
      const shares = sharesOnExDate({ current: current[symbol] || 0, trades: mine, exDate: e.exDate });
      if (!(shares > 0)) continue;
      const r = await adb.run("INSERT INTO dividends (symbol, exDate, payDate, perShare, shares, amount) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (symbol, exDate) DO NOTHING", [symbol, e.exDate, i.exDate === e.exDate ? i.payDate : null, e.amount, shares, Math.round(e.amount * shares * 100) / 100]);
      if (r?.changes !== 0) added++;
    }
  }
  return { added };
}

// Everything the Dividends page and the Holdings card show.
async function overview(day = today()) {
  const positions = await adb.many("SELECT symbol, shares, totalCost, divIncome FROM positions ORDER BY symbol");
  const info = await allInfo(positions, day);
  // A "received" row whose transaction was deleted on the Transactions page is owed again.
  const rows = (await adb.many(`SELECT d.*, t.id AS txExists FROM dividends d LEFT JOIN transactions t ON t.id = d.transactionId ORDER BY d.exDate DESC, d.symbol`))
    .map(({ txExists, ...r }) => (r.status === "received" && !txExists ? { ...r, status: "expected", transactionId: null } : r));
  const byHolding = positions.map((p) => {
    const i = info[p.symbol];
    const annual = i.rate * p.shares;
    return {
      symbol: p.symbol, shares: p.shares, rate: i.rate, basis: i.basis, perYear: i.perYear,
      annualIncome: annual,
      yieldOnPrice: i.price && i.rate ? i.rate / i.price : null,
      yieldOnCost: p.totalCost > 0 && annual ? annual / p.totalCost : null,
      receivedTotal: p.divIncome || 0,
    };
  }).filter((h) => h.rate > 0).sort((a, b) => b.annualIncome - a.annualIncome);

  // Next 60 days: declared ex-dates and pay dates from Yahoo's calendar, amount at today's shares.
  const horizon = isoDaysAgo(day, -60);
  const upcoming = positions.flatMap((p) => {
    const i = info[p.symbol];
    // The latest actual payment per share is the best guess for the next one.
    const perShare = i.lastPerShare ?? (i.rate && i.perYear ? i.rate / i.perYear : null);
    const out = [];
    if (i.exDate && i.exDate >= day && i.exDate <= horizon) out.push({ symbol: p.symbol, kind: "ex", date: i.exDate, payDate: i.payDate, estAmount: perShare ? perShare * p.shares : null });
    else if (i.payDate && i.payDate >= day && i.payDate <= horizon && i.exDate && i.exDate < day) out.push({ symbol: p.symbol, kind: "pay", date: i.payDate, exDate: i.exDate });
    return out;
  }).sort((a, b) => a.date.localeCompare(b.date));

  const received = (await adb.one("SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE type = 'dividend' AND date >= ?", [TRACKING_START])).s;
  // Two different sources (N-07): positions.divIncome is IMPORTED history (Schwab, before the ledger
  // existed), the ledger total is what was recorded since TRACKING_START. Never add or compare them as one.
  const imported = (await adb.one("SELECT COALESCE(SUM(divIncome), 0) AS s FROM positions")).s;
  // Dividends on symbols no longer held have no position row to credit; they live only in the ledger.
  const closed = (await adb.one("SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE type = 'dividend' AND date >= ? AND symbol NOT IN (SELECT symbol FROM positions)", [TRACKING_START])).s;
  return {
    trackingStart: TRACKING_START,
    totals: {
      annualIncome: byHolding.reduce((s, h) => s + h.annualIncome, 0),
      receivedSinceStart: received,
      importedBeforeTracking: imported,
      closedPositionDividends: closed,
      owed: rows.filter((r) => r.status === "expected").reduce((s, r) => s + r.amount, 0),
      payers: byHolding.length,
    },
    rows, byHolding, upcoming,
  };
}

// Mark a logged dividend as paid: records a dividend transaction (credits cash and the
// holding's dividend total) for the amount actually received, which can differ (fractional
// shares, rounding, foreign withholding on ADRs like CJPRY).
async function markReceived({ symbol, exDate, amount, date, createdBy = "" }) {
  const row = await adb.one("SELECT * FROM dividends WHERE symbol = ? AND exDate = ?", [symbol, exDate]);
  if (!row) throw Object.assign(new Error("No dividend logged for that ticker and ex-date."), { status: 404 });
  if (row.status === "received" && row.transactionId && await adb.one("SELECT 1 FROM transactions WHERE id = ?", [row.transactionId])) {
    throw Object.assign(new Error("Already marked received."), { status: 409 });
  }
  const amt = Number.isFinite(amount) && amount > 0 ? amount : row.amount;
  const tx = await recordTransaction({ date: [date || row.payDate || today(), today()].sort()[0], type: "dividend", symbol, amount: Math.round(amt * 100) / 100, note: `Dividend, ex-date ${exDate}`, createdBy });
  await adb.run("UPDATE dividends SET status = 'received', transactionId = ? WHERE symbol = ? AND exDate = ?", [tx.id, symbol, exDate]);
  return tx;
}

async function setSkipped({ symbol, exDate, skipped }) {
  const info = await adb.run("UPDATE dividends SET status = ? WHERE symbol = ? AND exDate = ? AND status != 'received'", [skipped ? "skipped" : "expected", symbol, exDate]);
  if (!info.changes) throw Object.assign(new Error("No unreceived dividend logged for that ticker and ex-date."), { status: 404 });
}

module.exports = { TRACKING_START, annualRate, paymentsPerYear, newExDates, sharesOnExDate, syncDividends, overview, markReceived, setSkipped };
