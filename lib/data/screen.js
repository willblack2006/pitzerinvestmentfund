// Screener provider: Finviz when a key is set, otherwise the last stored snapshot. Rows carry source/as_of/license.
const adb = require("../db");
const finviz = require("./finviz");

const MAX_AGE_MS = 60 * 1000;   // on-demand pulls reuse a result newer than this
let lastPull = { at: 0, key: "", rows: null };

async function saveSnapshot(rows) {
  await adb.tx(async (t) => {
    for (const r of rows) {
      await t.run(
        "INSERT INTO screen_snapshot (symbol, payload, source, as_of, license) VALUES (@symbol, @payload, @source, @as_of, @license) ON CONFLICT (symbol) DO UPDATE SET payload = excluded.payload, source = excluded.source, as_of = excluded.as_of, license = excluded.license",
        { symbol: r.symbol, payload: JSON.stringify(r), source: r.source, as_of: r.as_of, license: r.license });
    }
  });
}

async function snapshotRows() {
  return (await adb.many("SELECT payload FROM screen_snapshot ORDER BY symbol")).map((r) => JSON.parse(r.payload));
}

const CAP_MIN = { mega: 200e9, large: 10e9, mid: 2e9, small: 300e6, micro: 0 };
function matches(r, f) {
  if (f.sector && String(r.sector || "").toLowerCase() !== String(f.sector).toLowerCase()) return false;
  if (f.marketCap && CAP_MIN[f.marketCap] != null && !((r.marketCap ?? 0) >= CAP_MIN[f.marketCap])) return false;
  if (f.peMax != null && !(r.pe != null && r.pe > 0 && r.pe <= Number(f.peMax))) return false;
  if (f.dividendYieldMin != null && !((r.dividendYield ?? 0) >= Number(f.dividendYieldMin))) return false;
  if (f.priceMin != null && !((r.price ?? 0) >= Number(f.priceMin))) return false;
  if (f.avgVolumeMin != null && !((r.avgVolume ?? r.volume ?? 0) >= Number(f.avgVolumeMin))) return false;
  return true;
}

// Returns { rows, source, as_of, configured, stale }.
async function screen(filters = {}, { limit = 100, refresh = false, fetchImpl } = {}) {
  const key = JSON.stringify(filters);
  if (finviz.configured()) {
    if (!refresh && lastPull.key === key && Date.now() - lastPull.at < MAX_AGE_MS) return { rows: lastPull.rows.slice(0, limit), source: "finviz", as_of: lastPull.rows[0]?.as_of || null, configured: true, stale: false };
    try {
      // An unfiltered pull is the whole universe and is stored whole; a filtered one only needs what was asked for.
      const rows = await finviz.screen({ filters, limit: Object.keys(filters).length ? Math.max(limit, 100) : 100000 }, { fetchImpl });
      lastPull = { at: Date.now(), key, rows };
      if (!Object.keys(filters).length) await saveSnapshot(rows);   // only an unfiltered pull is the "universe"
      return { rows: rows.slice(0, limit), source: "finviz", as_of: rows[0]?.as_of || null, configured: true, stale: false };
    } catch (e) {
      const rows = (await snapshotRows()).filter((r) => matches(r, filters));
      return { rows: rows.slice(0, limit), source: "snapshot", as_of: rows[0]?.as_of || null, configured: true, stale: true, error: e.message };
    }
  }
  const rows = (await snapshotRows()).filter((r) => matches(r, filters));
  return { rows: rows.slice(0, limit), source: rows.length ? "snapshot" : "none", as_of: rows[0]?.as_of || null, configured: false, stale: rows.length > 0 };
}

module.exports = { screen, saveSnapshot, snapshotRows, matches, _reset: () => { lastPull = { at: 0, key: "", rows: null }; } };
