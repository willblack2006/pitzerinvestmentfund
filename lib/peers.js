// FD-13 peer valuation strip and Compare "add sector peers": 4 to 6 peers for a stock from the stored
// screener snapshot (the nightly Finviz pull), nearest by market cap within the same industry when enough
// names share it, else the same sector. The license filter is applied before anything is picked.
// EV/EBITDA is not a field in the stored pull, so it is reported as unavailable, never estimated.
const { universeRows } = require("./data/screen");
const { canExpose } = require("./data/license");
const M = require("./metrics");

const pos = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const median = (xs) => {
  const s = xs.filter((x) => x != null).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const lineOf = (r) => ({
  symbol: r.symbol, name: r.name || null, marketCap: num(r.marketCap),
  pe: pos(r.pe), evEbitda: null, ps: pos(r.ps),
  salesGrowth: num(r.salesGrowthQoq), epsGrowthNextYear: num(r.epsGrowthNextYear),
});

// Sanity filter for peers: a market cap that implies over 1e11 shares at the stock's price is a unit error, and one
// 100x bigger or smaller than the target's is not a peer of its size. Dropped before picking, so medians use kept peers only.
function plausible(r, targetCap) {
  const cap = num(r.marketCap), price = num(r.price);
  if (!(cap > 0)) return false;
  if (price > 0 && cap / price > 1e11) return false;
  if (targetCap > 0 && (cap / targetCap > 100 || targetCap / cap > 100)) return false;
  return true;
}

// Pure: rows is the (license-filtered) universe. Returns { ok, ... } or { ok:false, reason }.
function pickPeers(rows, symbol, { n = 5 } = {}) {
  const sym = String(symbol || "").toUpperCase();
  const me = rows.find((r) => r.symbol === sym);
  if (!me) return { ok: false, reason: `${sym} is not in the stored screener universe, so there is no peer group.` };
  if (!me.sector) return { ok: false, reason: `${sym} has no sector in the stored data.` };
  const want = Math.max(4, Math.min(6, Number(n) || 5));
  const twin = M.companyOf(sym);
  const targetCap = num(me.marketCap) || 0;
  const pool = (r) => r.symbol !== sym && r.sector === me.sector && plausible(r, targetCap) && (!twin || M.companyOf(r.symbol) !== twin) && (pos(r.pe) || pos(r.ps));
  const sameIndustry = me.industry ? rows.filter((r) => pool(r) && r.industry === me.industry) : [];
  const basis = sameIndustry.length >= 4 ? "industry" : "sector";
  const cands = basis === "industry" ? sameIndustry : rows.filter(pool);
  const cap = num(me.marketCap) || 0;
  const peers = cands.sort((a, b) => Math.abs(Math.log(a.marketCap / (cap || a.marketCap))) - Math.abs(Math.log(b.marketCap / (cap || b.marketCap)))).slice(0, want);
  if (peers.length < 4) return { ok: false, reason: `Only ${peers.length} comparable ${me.sector} names in the stored data (need 4).`, sector: me.sector };
  const lines = peers.map(lineOf);
  const med = (k) => median(lines.map((l) => l[k]));
  const mine = lineOf(me);
  const medians = { pe: med("pe"), evEbitda: null, ps: med("ps"), salesGrowth: med("salesGrowth"), epsGrowthNextYear: med("epsGrowthNextYear") };
  const vs = (a, b) => (a != null && b != null && b > 0 ? a / b - 1 : null);
  return {
    ok: true, symbol: sym, sector: me.sector, industry: me.industry || null, basis, me: mine, peers: lines, medians,
    premium: { pe: vs(mine.pe, medians.pe), ps: vs(mine.ps, medians.ps) },
    unavailable: [{ field: "evEbitda", reason: "EV/EBITDA is not part of the stored screener pull." }],
    note: "Similar size, same " + basis + ": the nearest by market cap. Peers with an implausible market cap are left out. Multiples at or below zero are left out, and medians use only the peers that have one.",
  };
}

async function forSymbol(symbol, opts = {}) {
  const rows = (await universeRows()).filter((r) => canExpose(r, "members"));
  const out = pickPeers(rows, symbol, opts);
  const stamp = rows.find((r) => r.as_of);
  return { ...out, source: stamp?.source || "Finviz", asOf: rows.reduce((m, r) => (r.as_of && r.as_of > m ? r.as_of : m), "") || null };
}

module.exports = { plausible, pickPeers, forSymbol, median };
