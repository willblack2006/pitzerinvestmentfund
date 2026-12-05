// The Finviz universe pull (Phase 2b): once a trading day after the US close, fetch every listed stock, store the
// full rows as the current snapshot (screen_snapshot) and one compact row per stock in screen_history. The screener,
// market overview and ticker pages read the snapshot, so they work all day without touching Finviz.
const adb = require("../db");
const finviz = require("./finviz");
const { saveSnapshot } = require("./screen");

const PULL_AFTER_UTC_HOUR = 21;   // US close is 20:00 or 21:00 UTC depending on daylight saving
const KEEP_DAYS = 400;
const day = (d) => d.toISOString().slice(0, 10);
const isWeekday = (d) => d.getUTCDay() >= 1 && d.getUTCDay() <= 5;

async function saveHistory(rows, today) {
  await adb.tx(async (t) => {
    for (const r of rows) {
      await t.run(`INSERT INTO screen_history (day, symbol, price, change_pct, volume, market_cap, pe) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (day, symbol) DO UPDATE SET price = excluded.price, change_pct = excluded.change_pct, volume = excluded.volume, market_cap = excluded.market_cap, pe = excluded.pe`,
      [today, r.symbol, r.price ?? null, r.changePct ?? null, r.volume ?? null, r.marketCap ?? null, r.pe ?? null]);
    }
  });
}

async function prune(now = new Date()) {
  const cutoff = day(new Date(now.getTime() - KEEP_DAYS * 864e5));
  return (await adb.run("DELETE FROM screen_history WHERE day < ?", [cutoff])).changes;
}

// Pulls now, regardless of the clock. Returns { rows, day }.
async function pullUniverse({ now = new Date(), fetchImpl } = {}) {
  const rows = await finviz.screen({ filters: {}, limit: 100000 }, { fetchImpl });
  if (rows.length < 500) throw new Error(`Finviz returned only ${rows.length} rows; not replacing the stored universe.`);
  await saveSnapshot(rows);
  if (isWeekday(now)) await saveHistory(rows, day(now));
  await prune(now);
  const filled = await backfillTracked({ fetchImpl }).catch(() => []);
  return { rows: rows.length, day: day(now), backfilled: filled.length };
}

// Daily closes for the fund's own names (holdings and watchlist) that have little stored history, from Finviz's quote
// export, so their 90-day chart on the ticker page works from the first day instead of after months of daily pulls.
// Never overwrites a day the universe pull already stored. Fails soft per symbol. Returns the symbols filled.
async function backfillTracked({ fetchImpl, max = 40, keepDays = 120 } = {}) {
  const symbols = [...new Set([...(await adb.many("SELECT symbol FROM positions")), ...(await adb.many("SELECT symbol FROM watchlist"))].map((r) => r.symbol))];
  const counts = new Map((await adb.many("SELECT symbol, COUNT(*) AS n FROM screen_history GROUP BY symbol")).map((r) => [r.symbol, Number(r.n)]));
  const todo = symbols.filter((s) => (counts.get(s) || 0) < 30).slice(0, max);
  const cutoff = day(new Date(Date.now() - keepDays * 864e5)), done = [];
  for (const symbol of todo) {
    try {
      const bars = (await finviz.quoteHistory(symbol, { fetchImpl })).filter((b) => b.day >= cutoff);
      await adb.tx(async (t) => { for (const b of bars) await t.run("INSERT INTO screen_history (day, symbol, price, volume) VALUES (?, ?, ?, ?) ON CONFLICT (day, symbol) DO NOTHING", [b.day, symbol, b.close, b.volume ?? null]); });
      done.push(symbol);
    } catch (err) { console.error(`[universe] history backfill for ${symbol} failed:`, err.message); }
  }
  return done;
}

// For the scheduler: pulls when the key is set, it is a weekday after the close, and today has no history yet.
async function maybePull({ now = new Date(), fetchImpl } = {}) {
  if (!finviz.configured() || !isWeekday(now) || now.getUTCHours() < PULL_AFTER_UTC_HOUR) return null;
  if ((await adb.one("SELECT 1 AS x FROM screen_history WHERE day = ? LIMIT 1", [day(now)]))) return null;
  return pullUniverse({ now, fetchImpl });
}

// A stock's recent daily rows, oldest first.
async function history(symbol, days = 90) {
  return adb.many("SELECT day, price, change_pct, volume, market_cap, pe FROM screen_history WHERE symbol = ? ORDER BY day DESC LIMIT ?", [String(symbol).toUpperCase(), days])
    .then((r) => r.reverse());
}

function schedule() {
  if (process.env.COLLECTORS === "off") return;
  require("../platform/jobs").register("universe:pull", { everyMs: 2 * 60 * 60 * 1000, delayMs: 10 * 60 * 1000, fn: () => maybePull() });
}

module.exports = { backfillTracked, pullUniverse, maybePull, history, prune, schedule, saveHistory };
