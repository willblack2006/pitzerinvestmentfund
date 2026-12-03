// Market views computed from the screener universe (Finviz pull or the last saved snapshot): sector breadth
// and the day's biggest movers. Pure functions over rows, so they work the same on either source.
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

module.exports = { overview, marketOverview };
