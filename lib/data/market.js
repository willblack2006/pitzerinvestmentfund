// Market views computed from the screener universe (Finviz pull or the last saved snapshot): sector breadth
// and the day's biggest movers. Pure functions over rows, so they work the same on either source.
const adb = require("../db");
const { screen } = require("./screen");

const MOVER_MIN_CAP = 2e9; // ignore tiny names when ranking movers
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

function overview(rows, { movers = 8 } = {}) {
  const bySector = new Map();
  for (const r of rows) {
    const k = r.sector || "Other";
    if (!bySector.has(k)) bySector.set(k, { sector: k, count: 0, marketCap: 0, capWeighted: 0, weight: 0, up: 0, down: 0 });
    const s = bySector.get(k);
    s.count++;
    const cap = num(r.marketCap), chg = num(r.changePct);
    if (cap) s.marketCap += cap;
    if (chg != null) {
      if (chg > 0) s.up++; else if (chg < 0) s.down++;
      if (cap) { s.capWeighted += chg * cap; s.weight += cap; }
    }
  }
  const sectors = [...bySector.values()].map((s) => ({
    sector: s.sector, count: s.count, marketCap: s.marketCap, up: s.up, down: s.down,
    changePct: s.weight ? s.capWeighted / s.weight : null,
  })).sort((a, b) => (b.marketCap || 0) - (a.marketCap || 0));
  const ranked = rows.filter((r) => num(r.changePct) != null && (num(r.marketCap) ?? 0) >= MOVER_MIN_CAP);
  const pick = (r) => ({ symbol: r.symbol, name: r.name || null, sector: r.sector || null, price: num(r.price), changePct: r.changePct, marketCap: num(r.marketCap) });
  return {
    sectors,
    gainers: [...ranked].sort((a, b) => b.changePct - a.changePct).slice(0, movers).map(pick),
    losers: [...ranked].sort((a, b) => a.changePct - b.changePct).slice(0, movers).map(pick),
    breadth: { up: rows.filter((r) => (r.changePct ?? 0) > 0).length, down: rows.filter((r) => (r.changePct ?? 0) < 0).length, total: rows.length },
  };
}

async function marketOverview(opts = {}) {
  const out = await screen({}, { limit: 5000, ...opts });
  return { ...overview(out.rows), source: out.source, as_of: out.as_of, configured: out.configured, stale: out.stale, error: out.error };
}

// Biggest movers over a longer window, from the daily history: latest stored day against the last stored day on or
// before (latest - days). Returns null when there is no history that old yet.
const RANGES = { "1w": 7, "1m": 30, "3m": 91 };
async function moversOver(range, { movers = 8 } = {}) {
  const days = RANGES[range];
  if (!days) throw Object.assign(new Error("Range must be 1w, 1m or 3m."), { status: 400, expose: true });
  const latest = (await adb.one("SELECT MAX(day) AS d FROM screen_history"))?.d;
  if (!latest) return null;
  const target = new Date(Date.parse(`${latest}T00:00:00Z`) - days * 864e5).toISOString().slice(0, 10);
  const base = (await adb.one("SELECT MAX(day) AS d FROM screen_history WHERE day <= ?", [target]))?.d;
  if (!base) return null;
  const q = (dir) => adb.many(`SELECT a.symbol AS symbol, a.price AS price, a.market_cap AS marketCap, (a.price / b.price - 1) * 100 AS changePct
    FROM screen_history a JOIN screen_history b ON b.symbol = a.symbol AND b.day = ?
    WHERE a.day = ? AND a.market_cap >= ? AND a.price IS NOT NULL AND b.price > 0
    ORDER BY (a.price / b.price) ${dir} LIMIT ?`, [base, latest, MOVER_MIN_CAP, movers]);
  return { range, from: base, to: latest, gainers: await q("DESC"), losers: await q("ASC") };
}

module.exports = { overview, marketOverview, moversOver, RANGES };
