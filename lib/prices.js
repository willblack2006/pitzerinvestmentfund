const yahoo = require("./sources/yahoo");
const { marketDate } = require("./metrics");

// Latest close for each symbol (Yahoo 5-day chart, cached 15 min per symbol). Runs a few at a
// time so a 30+ name portfolio doesn't fire every request at once.
async function latestPrices(symbols, concurrency = 6) {
  const out = {};
  // Live quotes first (one batched call); fall back to daily charts for anything missing.
  try {
    const quotes = await yahoo.getQuotes(symbols);
    for (const [sym, q] of Object.entries(quotes)) {
      // The market (New York) date of the quote: an evening quote is still that day's session (N-09).
      out[sym] = { price: q.price, date: marketDate(q.time || new Date()), time: q.time || null, previousClose: q.previousClose ?? null, change: q.changePct != null ? q.changePct / 100 : null };
    }
  } catch { /* fall through to charts */ }
  const queue = [...new Set(symbols)].filter((s) => !out[s]);
  async function worker() {
    while (queue.length) {
      const s = queue.shift();
      try {
        const chart = await yahoo.getChart(s, "5d", "1d");
        const last = chart.at(-1), prev = chart.at(-2);
        if (last) out[s] = { price: last.close, date: last.date, time: null, previousClose: prev ? prev.close : null, change: prev ? last.close / prev.close - 1 : null };
      } catch { /* leave missing */ }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return out;
}

// Daily bars for many symbols (1y by default), same concurrency rules. The third argument is a
// concurrency number or { basis, concurrency }. basis "price" (default) keeps Yahoo's closes, for
// price levels and valuation; basis "tr" gives total-return bars (toTotalReturn) for anything
// that measures return, volatility or correlation. Symbols whose series had to stay on price
// closes are listed in the result's non-enumerable `rawSymbols`.
async function histories(symbols, range = "1y", opts = {}) {
  const { basis = "price", concurrency = 6 } = typeof opts === "number" ? { concurrency: opts } : opts || {};
  const out = {};
  const rawSymbols = [];
  const queue = [...new Set(symbols)];
  async function worker() {
    while (queue.length) {
      const s = queue.shift();
      try {
        const bars = await yahoo.getChart(s, range, "1d");
        if (basis !== "tr") out[s] = bars;
        else {
          const tr = toTotalReturn(bars);
          out[s] = tr.bars;
          if (tr.basis === "raw") rawSymbols.push(s);
        }
      } catch { /* skip */ }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  Object.defineProperty(out, "rawSymbols", { value: rawSymbols.sort(), enumerable: false });
  return out;
}

const trHistories = (symbols, range = "1y", concurrency = 6) => histories(symbols, range, { basis: "tr", concurrency });

const toTotalReturn = (bars) => yahoo.totalReturnSeries(bars);

// Basis label for a response: "tr" when every series is total return, else "raw" with the symbols.
function basisOf(hist) {
  const raw = hist?.rawSymbols || [];
  return raw.length ? { basis: "raw", rawSymbols: raw } : { basis: "tr" };
}

// Smallest Yahoo daily range that reaches back to `startDay` (YYYY-MM-DD) from `today`, and at
// least `min`. A few days of slack so the bar on the start day itself is inside the window.
const RANGES = [["1y", 360], ["2y", 725], ["5y", 1820], ["10y", 3645], ["max", Infinity]];
function rangeCovering(startDay, { today = marketDate(), min = "1y" } = {}) {
  const days = startDay ? (Date.parse(today) - Date.parse(startDay)) / 864e5 : 0;
  const floor = Math.max(0, RANGES.findIndex(([r]) => r === min));
  const need = RANGES.findIndex(([, d]) => (Number.isFinite(days) ? days : 0) <= d);
  return RANGES[Math.max(floor, need)][0];
}

module.exports = { latestPrices, histories, trHistories, toTotalReturn, basisOf, rangeCovering };
