// Position sizing helper (E5, FD-4). ADVISORY ONLY: it suggests a size for a pitch from conviction, volatility and the
// policy caps, and shows each step. It never writes a pitch or a trade. Volatility is the shared lib/metrics
// annualized 3-month figure; the combined share-class exposure (GOOG + GOOGL) comes from lib/metrics capExposures.
const M = require("./metrics");
const registry = require("./metrics/registry");

// Conviction 1..5 -> starting size as % of NAV before volatility and caps. A house heuristic, shown on the page.
const BASE_PCT = { 1: 1, 2: 2, 3: 3.5, 4: 5, 5: 7 };
const REF_VOL = 25; // annualized %: a stock this volatile keeps the starting size
const SCALE_MIN = 0.5, SCALE_MAX = 1.25;
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r1 = (n) => Math.round(n * 10) / 10;

// Accepts 1-5, or a confidence percentage 0-100 (the pitch form's field) mapped to 1-5.
function convictionOf(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n <= 5) return Math.round(n);
  return Math.min(5, Math.max(1, Math.ceil(n / 20)));
}

// rows: [{ symbol, weight (fraction of NAV), name? }] of the current holdings. settings: policy limits (percent).
function suggest({ symbol, conviction, vol, rows = [], cashPct = null, settings = {}, direction = "buy" }) {
  const sym = M.normSymbol(String(symbol || ""));
  const steps = [], caps = [], missing = [];
  const c = convictionOf(conviction);
  if (direction === "trim" || direction === "sell") {
    return { symbol: sym, advisory: true, suggestedPct: null, steps, caps, missing, note: "Sizing is for buys and adds. For a trim or sell, the Targets & rebalance page shows what whole-share trade would reach a target." };
  }
  if (!c) { missing.push("Enter a conviction from 1 to 5 (or the confidence percentage) to get a suggestion."); return { symbol: sym, advisory: true, suggestedPct: null, steps, caps, missing }; }
  let size = BASE_PCT[c];
  steps.push({ label: "Conviction", value: `${c} of 5`, note: `Starting size ${size}% of the fund` });
  let scale = 1;
  if (isNum(vol) && vol > 0) {
    scale = Math.min(SCALE_MAX, Math.max(SCALE_MIN, REF_VOL / vol));
    steps.push({ label: "Volatility", value: `${r1(vol)}% a year (3 months)`, note: `Scaled by ${scale.toFixed(2)} (reference ${REF_VOL}%, limited to ${SCALE_MIN} to ${SCALE_MAX}): a more volatile stock gets a smaller position` });
  } else { missing.push("Volatility isn't available for this ticker (not enough price history), so the size is not volatility-adjusted."); }
  size *= scale;
  const raw = size;
  steps.push({ label: "Before caps", value: `${r1(raw)}%`, note: "" });
  // Policy caps. The current company exposure counts share classes together (GOOG + GOOGL).
  // The candidate joins the list at weight 0 so a share class of an already-held company is grouped with it.
  const list = rows.map((r) => ({ symbol: r.symbol, name: r.name, weight: (r.weight || 0) * 100 }));
  if (!list.some((r) => r.symbol === sym)) list.push({ symbol: sym, weight: 0 });
  const exposures = M.capExposures(list);
  const own = exposures.find((e) => e.symbols.includes(sym));
  const held = own ? own.weight : 0;
  const maxPos = settings.maxPositionPct;
  let binding = null;
  if (isNum(maxPos)) {
    const room = Math.max(0, maxPos - held);
    caps.push({ label: own && own.symbols.length > 1 ? `Position cap, ${own.symbols.join(" + ")} combined` : "Position cap", limitPct: maxPos, currentPct: r1(held), roomPct: r1(room) });
    if (size > room) { size = room; binding = own && own.symbols.length > 1 ? "share-class combined cap" : "position cap"; }
  } else { missing.push("No maximum position size is set in the policy, so no position cap was applied."); }
  if (isNum(cashPct) && isNum(settings.minCashPct)) {
    const room = Math.max(0, cashPct - settings.minCashPct);
    caps.push({ label: "Cash above the policy minimum", limitPct: settings.minCashPct, currentPct: r1(cashPct), roomPct: r1(room) });
    if (size > room) { size = room; binding = "minimum cash"; }
  }
  size = Math.max(0, size);
  steps.push({ label: "After caps", value: `${r1(size)}%`, note: binding ? `Held down by the ${binding}` : "No cap binds" });
  return { symbol: sym, advisory: true, conviction: c, volatilityPct: isNum(vol) ? vol : null, rawPct: r1(raw), suggestedPct: r1(size), binding, currentPct: r1(held), steps, caps, missing,
    note: "Advisory only: a starting point for the discussion. It does not change the pitch, and the pre-trade checks still run when a trade is recorded." };
}

async function forSymbol(symbol, { conviction, direction = "buy", deps = {} } = {}) {
  const sym = M.normSymbol(String(symbol || ""));
  const portfolio = deps.portfolio || require("./portfolio");
  const { v, settings } = await portfolio.currentValuation();
  let vol = null;
  try {
    const yahoo = deps.yahoo || require("./sources/yahoo");
    // Volatility on total return (adjusted closes), so a split or dividend isn't a fake move (C1).
    const closes = require("./sources/yahoo").totalReturn(await yahoo.getChart(sym, "1y", "1d")).map((b) => b.close).filter(isNum);
    vol = registry.volAt(closes, 63);
  } catch { /* leave null: the result says so */ }
  const nav = v.nav || 0;
  return suggest({ symbol: sym, conviction, vol, rows: v.rows.map((r) => ({ symbol: r.symbol, weight: r.weight })), cashPct: nav ? (v.cash / nav) * 100 : null, settings, direction });
}

module.exports = { suggest, forSymbol, convictionOf, BASE_PCT, REF_VOL };
