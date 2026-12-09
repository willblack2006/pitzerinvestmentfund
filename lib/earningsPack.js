// Earnings-week pack (E5, FD-21): one printable page of the holdings and watchlist names reporting in the next 7
// days: date, the position, the last reported quarters, price reaction history (FD-17), the thesis KPIs to watch and
// research links. The agenda line reuses E4's meetings.agendaItems so the pack and a meeting say the same thing.
// Needs a Finnhub key for the dates; without one it says so and lists nothing.
const adb = require("./db");
const M = require("./metrics");
const meetings = require("./meetings");
const history = require("./earningsHistory");

const DAYS = 7;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const NO_KEY = "Upcoming earnings dates need a Finnhub key (FINNHUB_API_KEY), which isn't set, so no earnings-week pack can be built.";

function kpiLines(pillars) {
  const { describeRule } = require("./thesis/kpi");
  return pillars.map((p) => ({
    pillar: p.text, status: p.status,
    kpi: p.kpi ? `${p.kpi.label || p.kpi.metric} ${describeRule(p.kpi)}` : null,
  }));
}

// deps: { finnhub, yahoo, valuation: async () => ({ v }), pillars: async (sym) => [] } (tests pass fakes).
async function build({ today = new Date().toISOString().slice(0, 10), days = DAYS, deps = {} } = {}) {
  const finnhub = deps.finnhub || require("./sources/finnhub");
  const out = { from: today, to: addDays(today, days), days, available: true, reason: "", names: [], agenda: [], meeting: null };
  const held = (await adb.many("SELECT symbol FROM positions WHERE shares > 0")).map((r) => M.normSymbol(r.symbol));
  const watched = new Set([
    ...(await adb.many("SELECT symbol FROM watchlist")).map((r) => r.symbol),
    ...(await adb.many("SELECT i.symbol FROM watchlist_items i JOIN watchlists w ON w.id = i.listId WHERE w.visibility = 'club'")).map((r) => r.symbol),
  ].map((s) => M.normSymbol(s)));
  const symbols = [...new Set([...held, ...watched])];
  if (!finnhub.apiKey()) return { ...out, available: false, reason: NO_KEY };
  if (!symbols.length) return { ...out, reason: "No holdings or watchlist names yet." };
  let events;
  try { events = (await finnhub.getEarningsCalendar(symbols, today, out.to)).sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol)); }
  catch (e) { return { ...out, available: false, reason: `Upcoming earnings could not be loaded: ${e.message}` }; }
  let valuation = null;
  try { valuation = deps.valuation ? await deps.valuation() : (await require("./portfolio").currentValuation()).v; } catch { /* positions show without weights */ }
  const rowOf = new Map((valuation?.rows || []).map((r) => [r.symbol, r]));
  const store = deps.pillars ? null : require("./thesis/store");
  for (const e of events) {
    const sym = M.normSymbol(e.symbol);
    const r = rowOf.get(sym);
    const rh = await history.forSymbol(sym, { limit: 4, deps });
    let pillars = [];
    try { pillars = deps.pillars ? await deps.pillars(sym) : await store.listPillars(sym); } catch { /* none */ }
    const enc = encodeURIComponent(sym);
    out.names.push({
      symbol: sym, date: e.date, hour: e.hour || "", epsEstimate: e.epsEstimate ?? null, revenueEstimate: e.revenueEstimate ?? null,
      held: held.includes(sym),
      position: r ? { shares: r.shares, value: r.value, weightPct: r.weight != null ? r.weight * 100 : null, gainPct: r.gainPct != null ? r.gainPct * 100 : null } : null,
      lastQuarters: rh.rows.slice(0, 4).map((x) => ({ date: x.date, epsActual: x.epsActual, epsEstimate: x.epsEstimate, surprisePct: x.surprisePct != null ? x.surprisePct * 100 : null, revenueActual: x.revenueActual, revenueEstimate: x.revenueEstimate })),
      reaction: { available: rh.available, reason: rh.reason, summary: rh.summary, rows: rh.rows.map(({ date, move1d, move5d, vs1d, vs5d, timing }) => ({ date, move1d, move5d, vs1d, vs5d, timing })) },
      kpis: kpiLines(pillars),
      links: [["Research", `#/research/${enc}`], ["Thesis", `#/research/${enc}/thesis`], ["Financials", `#/research/${enc}/financials`], ["Filings", `#/research/${enc}/filings`], ["Events", `#/research/${enc}/events`]],
    });
  }
  // E4 agenda lines for held names (what a meeting would list), and the latest meeting to put them in.
  out.agenda = meetings.agendaItems({ earnings: out.names.filter((n) => n.held).map((n) => ({ symbol: n.symbol, date: n.date, hour: n.hour })) }).map((i) => ({ title: i.title, detail: i.detail, symbol: i.symbol }));
  try { out.meeting = (await adb.one("SELECT id, title, meeting_date FROM meetings ORDER BY meeting_date DESC, id DESC LIMIT 1")) || null; } catch { /* no table yet */ }
  if (!out.names.length) out.reason = `No holdings or watchlist names report between ${today} and ${out.to}.`;
  return out;
}

module.exports = { build, kpiLines, NO_KEY, DAYS };
