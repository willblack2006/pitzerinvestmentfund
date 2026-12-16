// One sector source for the whole app: the same classification Allocation uses (Yahoo asset profile, cached 30 days
// in api_cache by lib/sources/yahoo.getSector). Coverage, Alerts, the earnings calendar and Today's "My names" all
// go through here so a holding is never "Unclassified" on one page and "Technology" on another.
const adb = require("./db");

const SECTORS = ["Basic Materials", "Communication Services", "Consumer Cyclical", "Consumer Defensive", "Energy", "Financial Services",
  "Healthcare", "Industrials", "Real Estate", "Technology", "Utilities", "ETF / Fund"];
const UNCLASSIFIED = "Unclassified";

const withTimeout = (p, ms, fallback) => new Promise((resolve) => {
  const t = setTimeout(() => resolve(fallback), ms);
  Promise.resolve(p).then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(fallback); });
});

// Cache only (no vendor call): symbol -> { sector, name } for every symbol Allocation has already classified.
async function cachedSectors(symbols) {
  const out = {};
  const list = [...new Set((symbols || []).map((s) => String(s).toUpperCase()))];
  if (!list.length) return out;
  try {
    const rows = await adb.many(`SELECT cache_key, payload FROM api_cache WHERE cache_key IN (${list.map(() => "?").join(",")})`, list.map((s) => `yahoo_sector_${s}`));
    for (const r of rows) {
      try { const p = JSON.parse(r.payload); out[r.cache_key.slice("yahoo_sector_".length)] = { sector: p.sector || "", name: p.name || "" }; } catch { /* corrupt row */ }
    }
  } catch { /* no cache table yet */ }
  return out;
}

// symbol -> { sector, name }. Cached values first; anything missing is looked up the way Allocation does it, within
// `timeoutMs` (a slow vendor leaves those names "Unclassified" for now rather than holding the page up).
async function classify(symbols, { timeoutMs = 4000 } = {}) {
  const list = [...new Set((symbols || []).map((s) => String(s).toUpperCase()))];
  const out = await cachedSectors(list);
  const missing = list.filter((s) => !out[s]);
  if (missing.length && timeoutMs > 0) {
    const live = await withTimeout(require("./portfolio").sectorsFor(missing), timeoutMs, {});
    for (const [s, v] of Object.entries(live)) if (v && !v.failed) out[s] = { sector: v.sector || "", name: v.name || "" };
  }
  for (const s of list) if (!out[s]) out[s] = { sector: "", name: "" };
  return out;
}

// symbol -> company name from what is already stored (Allocation's cached profile, the screener snapshot, the
// security master). No vendor calls, so it is safe on a page that must load fast.
async function namesFor(symbols) {
  const list = [...new Set((symbols || []).map((s) => String(s).toUpperCase()))];
  const out = {};
  if (!list.length) return out;
  for (const [s, v] of Object.entries(await cachedSectors(list))) if (v.name) out[s] = v.name;
  const marks = list.map(() => "?").join(",");
  const rest = () => list.filter((s) => !out[s]);
  try {
    for (const r of await adb.many(`SELECT symbol, payload FROM screen_snapshot WHERE symbol IN (${marks})`, list)) {
      try { const n = JSON.parse(r.payload).name; if (n && !out[r.symbol]) out[r.symbol] = n; } catch { /* corrupt row */ }
    }
  } catch { /* no snapshot table */ }
  if (rest().length) {
    try { for (const r of await adb.many(`SELECT ticker, name FROM securities WHERE ticker IN (${rest().map(() => "?").join(",")})`, rest())) if (r.name) out[r.ticker] = r.name; } catch { /* no security master */ }
  }
  return out;
}

const sectorLabel = (v) => (v && v.sector) || UNCLASSIFIED;

// Pure: keep items whose sector (via sectorOf: symbol -> sector string) is one of `selected`. No selection keeps all.
function filterBySector(items, sectorOf, selected, symbolOf = (x) => x.symbol) {
  if (!selected || !selected.length) return items;
  const want = new Set(selected.map((s) => String(s).toLowerCase()));
  return items.filter((x) => { const s = sectorOf[String(symbolOf(x) || "").toUpperCase()]; return s && want.has(String(s).toLowerCase()); });
}

module.exports = { namesFor, SECTORS, UNCLASSIFIED, classify, cachedSectors, sectorLabel, filterBySector, withTimeout };
