// Holding review queue (E5, FD-8): holdings ordered by how much they need a review now. Four signals, each shown
// with its points so the order is explainable: time since last review (E4 coverage), drawdown (from cost, and from
// the 1-year high when prices load), thesis staleness (note age, weakened pillars) and earnings in the next 14 days.
const adb = require("./db");
const M = require("./metrics");
const registry = require("./metrics/registry");

const MAX = { review: 35, drawdown: 25, thesis: 25, earnings: 15 };
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const ageDays = (iso, today) => (iso ? Math.floor((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${String(iso).slice(0, 10)}T12:00:00Z`)) / 864e5) : null);

// One holding. f: { symbol, reviewAgeDays|null, gainPct (fraction)|null, fromHighPct (negative fraction)|null,
// thesisAgeDays|null, hasThesis, weakPillars, earningsInDays|null }.
function score(f) {
  const parts = [], reasons = [];
  const rev = f.reviewAgeDays == null ? MAX.review : MAX.review * clamp(f.reviewAgeDays / 180);
  parts.push({ key: "review", points: rev }); reasons.push(f.reviewAgeDays == null ? "Never reviewed" : `Last reviewed ${f.reviewAgeDays} days ago`);
  const costDd = isNum(f.gainPct) && f.gainPct < 0 ? -f.gainPct : 0, highDd = isNum(f.fromHighPct) && f.fromHighPct < 0 ? -f.fromHighPct : 0;
  const dd = MAX.drawdown * clamp(Math.max(costDd / 0.3, highDd / 0.4));
  parts.push({ key: "drawdown", points: dd });
  if (costDd >= 0.1) reasons.push(`Down ${(costDd * 100).toFixed(0)}% from cost`);
  if (highDd >= 0.15) reasons.push(`${(highDd * 100).toFixed(0)}% below its 1-year high`);
  let th = !f.hasThesis ? MAX.thesis : MAX.thesis * clamp((f.thesisAgeDays ?? 365) / 180);
  if (f.weakPillars > 0) th = Math.min(MAX.thesis, th + 10);
  parts.push({ key: "thesis", points: th });
  if (!f.hasThesis) reasons.push("No thesis written"); else if ((f.thesisAgeDays ?? 0) > 90) reasons.push(`Thesis not updated for ${f.thesisAgeDays} days`);
  if (f.weakPillars > 0) reasons.push(`${f.weakPillars} thesis pillar${f.weakPillars > 1 ? "s" : ""} weakened or broken`);
  const er = f.earningsInDays == null ? 0 : MAX.earnings * clamp(1 - f.earningsInDays / 14);
  parts.push({ key: "earnings", points: er });
  if (f.earningsInDays != null) reasons.push(f.earningsInDays <= 0 ? "Reports today" : `Reports in ${f.earningsInDays} day${f.earningsInDays > 1 ? "s" : ""}`);
  const total = parts.reduce((s, p) => s + p.points, 0);
  return { score: Math.round(total), parts: parts.map((p) => ({ ...p, points: Math.round(p.points * 10) / 10 })), reasons };
}

// deps: { valuation, coverage, finnhub, yahoo } for tests. Missing signals are named in `missing`, never guessed.
async function build({ today = new Date().toISOString().slice(0, 10), deps = {} } = {}) {
  const missing = [];
  let v;
  try { v = deps.valuation ? await deps.valuation() : (await require("./portfolio").currentValuation()).v; } catch (e) { return { asOf: today, rows: [], missing: [`Positions could not be valued: ${e.message}`], links: LINKS }; }
  const cov = deps.coverage ? await deps.coverage() : await require("./ideaDesk").coverage();
  const covOf = new Map(cov.rows.map((r) => [r.symbol, r]));
  const notes = new Map((await adb.many("SELECT symbol, thesis, updatedAt FROM research_notes")).map((n) => [M.normSymbol(n.symbol), n]));
  const weak = new Map();
  try {
    for (const r of await adb.many("SELECT symbol, COUNT(*) AS n FROM thesis_pillars WHERE retiredAt IS NULL AND status IN ('weakened','broken') GROUP BY symbol")) weak.set(M.normSymbol(r.symbol), Number(r.n));
  } catch { /* table missing: no pillar signal */ }
  const finnhub = deps.finnhub || require("./sources/finnhub");
  const symbols = v.rows.map((r) => r.symbol);
  const earn = new Map();
  if (!finnhub.apiKey()) missing.push("Upcoming earnings are not factored in: no Finnhub key is set.");
  else {
    try { for (const e of await finnhub.getEarningsCalendar(symbols, today, new Date(Date.parse(`${today}T12:00:00Z`) + 14 * 864e5).toISOString().slice(0, 10))) { const k = M.normSymbol(e.symbol); if (!earn.has(k) || earn.get(k).date > e.date) earn.set(k, e); } }
    catch (e) { missing.push(`Upcoming earnings could not be loaded: ${e.message}`); }
  }
  const yahoo = deps.yahoo || require("./sources/yahoo");
  const high = {};
  let chartFail = 0;
  await Promise.all(symbols.map(async (s) => {
    try { const closes = (await yahoo.getChart(s, "1y", "1d")).map((b) => b.close).filter(isNum); const dd = registry.drawdownAt(closes); if (isNum(dd)) high[s] = dd / 100; } catch { chartFail++; }
  }));
  if (chartFail) missing.push(`Drawdown from the 1-year high is missing for ${chartFail} holding${chartFail > 1 ? "s" : ""} (no price history); cost-based drawdown is still used.`);
  const rows = v.rows.map((r) => {
    const c = covOf.get(r.symbol), n = notes.get(r.symbol), e = earn.get(r.symbol);
    const f = {
      symbol: r.symbol, reviewAgeDays: c ? c.ageDays : null, gainPct: r.gainPct, fromHighPct: high[r.symbol] ?? null,
      hasThesis: !!n?.thesis?.trim(), thesisAgeDays: n?.thesis?.trim() ? ageDays(n.updatedAt, today) : null, weakPillars: weak.get(r.symbol) || 0,
      earningsInDays: e ? Math.max(0, ageDays(today, e.date)) : null,
    };
    return { symbol: r.symbol, weightPct: r.weight != null ? r.weight * 100 : null, gainPct: isNum(r.gainPct) ? r.gainPct * 100 : null, fromHighPct: isNum(f.fromHighPct) ? f.fromHighPct * 100 : null,
      lastReviewed: c?.lastReviewed || null, owner: c?.owner || null, reviewedBy: c?.reviewedBy || null, neverReviewed: !c?.lastReviewed, stale: f.reviewAgeDays == null || f.reviewAgeDays > 90, reviewAgeDays: f.reviewAgeDays, thesisAgeDays: f.thesisAgeDays, hasThesis: f.hasThesis, weakPillars: f.weakPillars, earningsDate: e?.date || null, ...score(f) };
  }).sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
  return { asOf: today, rows, missing, weights: MAX, links: LINKS };
}
const LINKS = { coverage: "#/coverage", journal: "#/journal" };

module.exports = { build, score, MAX };
