// What the daily market scan agent reads (Phase 5e): how the fund's holdings and watchlist names moved in the stored
// Finviz universe, how wide the market was, and which nightly data checks are failing. Read-only; nothing here writes.
const adb = require("../db");
const { screen } = require("./screen");
const { canExpose } = require("./license");
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

async function scan() {
  const out = await screen({}, { limit: 100000 });
  const rows = out.rows.filter((r) => canExpose(r, "members"));
  const bySymbol = new Map(rows.map((r) => [r.symbol, r]));
  const owned = new Set((await adb.many("SELECT symbol FROM positions")).map((r) => r.symbol));
  const watched = new Set((await adb.many("SELECT symbol FROM watchlist")).map((r) => r.symbol));
  const names = [...new Set([...owned, ...watched])].sort();
  const found = [], missing = [];
  for (const symbol of names) {
    const r = bySymbol.get(symbol);
    if (!r) { missing.push(symbol); continue; }
    const chg = num(r.changePct);
    found.push({ symbol, owned: owned.has(symbol), name: r.name || null, sector: r.sector || null, price: num(r.price), changePct: chg, move: chg == null ? null : `${chg < 0 ? "down" : "up"} ${Math.abs(chg).toFixed(1)}%`, marketCap: num(r.marketCap), volume: num(r.volume), avgVolume: num(r.avgVolume) });
  }
  found.sort((a, b) => Math.abs(b.changePct ?? 0) - Math.abs(a.changePct ?? 0));
  const checks = await require("./validate").latest();
  return {
    source: out.source, as_of: out.as_of, stale: !!out.stale, universe: rows.length,
    breadth: { up: rows.filter((r) => (r.changePct ?? 0) > 0).length, down: rows.filter((r) => (r.changePct ?? 0) < 0).length },
    names: found, notInUniverse: missing,
    dataChecks: checks ? { ranAt: checks.ranAt, failing: (checks.results || []).filter((c) => ["fail", "error", "warn"].includes(c.status)).map((c) => ({ name: c.name, status: c.status, rowsAffected: c.bad || 0, error: c.error || null })) } : null,
  };
}

module.exports = { scan };
