// Liquidity watch (E2, FD-22): days to liquidate each holding = shares / (participation x average
// daily volume). Average volume comes from the nightly screener snapshot (3-month average, shares).
// A holding without volume data is shown as missing, never guessed.
const adb = require("./db");
const M = require("./metrics");

const PARTICIPATION = 0.2;  // we assume selling at most 20% of a day's volume
const WATCH_DAYS = 1;       // more than a day to exit: watch
const ILLIQUID_DAYS = 5;    // more than five days: illiquid

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

// rows: [{ symbol, shares, price, value, weight (fraction) }], volumes: { SYM: { avgVolume, asOf } }.
function assess(rows, volumes = {}, { participation = PARTICIPATION } = {}) {
  const out = rows.map((r) => {
    const vol = volumes[r.symbol];
    const avg = vol && isNum(vol.avgVolume) && vol.avgVolume > 0 ? vol.avgVolume : null;
    const days = avg ? r.shares / (participation * avg) : null;
    const status = days === null ? "no_data" : days > ILLIQUID_DAYS ? "illiquid" : days > WATCH_DAYS ? "watch" : "ok";
    return {
      symbol: r.symbol, shares: r.shares, value: r.value, weight: r.weight, avgVolume: avg,
      sharesPerDay: avg ? participation * avg : null, daysToLiquidate: days,
      pctOfAvgVolume: avg ? (r.shares / avg) * 100 : null, status, volumeAsOf: vol?.asOf || null,
    };
  }).sort((a, b) => (b.daysToLiquidate ?? -1) - (a.daysToLiquidate ?? -1));
  const known = out.filter((r) => r.daysToLiquidate !== null);
  return {
    rows: out, participation, watchDays: WATCH_DAYS, illiquidDays: ILLIQUID_DAYS,
    flagged: out.filter((r) => r.status === "illiquid" || r.status === "watch").length,
    missing: out.filter((r) => r.status === "no_data").length,
    // Share of NAV that takes longer than a day to sell (only holdings with volume data).
    weightOverWatch: known.filter((r) => r.daysToLiquidate > WATCH_DAYS).reduce((s, r) => s + (r.weight || 0), 0),
    fundDaysToLiquidate: known.length === out.length && known.length ? Math.max(...known.map((r) => r.daysToLiquidate)) : null,
  };
}

async function volumesFor(symbols) {
  const out = {};
  for (const s of symbols) {
    const row = await adb.one("SELECT payload, as_of FROM screen_snapshot WHERE symbol = ?", [s]) || await adb.one("SELECT payload, as_of FROM screen_snapshot WHERE symbol = ?", [s.replace(/-/g, ".")]);
    if (!row) continue;
    try { const p = JSON.parse(row.payload); const n = p.avgVolume === null || p.avgVolume === "" ? null : Number(p.avgVolume); out[s] = { avgVolume: Number.isFinite(n) ? n : null, asOf: row.as_of }; } catch { /* unreadable row = missing */ }
  }
  return out;
}

async function overview(opts = {}) {
  const { currentValuation } = require("./portfolio");
  const { v } = await currentValuation();
  const p = Number(opts.participation);
  const participation = p > 0 && p <= 1 ? p : PARTICIPATION;
  const volumes = await volumesFor(v.rows.map((r) => r.symbol));
  const res = assess(v.rows, volumes, { participation });
  return { ...res, nav: v.nav, source: "Finviz screener snapshot, 3-month average daily volume", asOf: Object.values(volumes).map((x) => x.asOf).sort().at(-1) || null };
}

module.exports = { assess, volumesFor, overview, PARTICIPATION, WATCH_DAYS, ILLIQUID_DAYS };
