// "Market data" strip on a ticker page: the Finviz fields stored for the stock (valuation, growth, ownership,
// street view), straight from the daily universe pull. Loads on its own so the page never waits on it.
// Server: routes/dataScreen.js (/api/data/ticker/:symbol).
import { esc, api, fmtCompact } from "../../shared.js";

const num = (n, d = 2) => (n == null ? "—" : Number(n).toFixed(d));
const pct = (n) => (n == null ? "—" : `${Number(n).toFixed(2)}%`);
const FIELDS = [
  ["Market cap", (r) => (r.marketCap == null ? "—" : `$${fmtCompact(r.marketCap)}`)],
  ["P/E", (r) => num(r.pe, 1)], ["Forward P/E", (r) => num(r.forwardPe, 1)], ["PEG", (r) => num(r.peg)],
  ["P/S", (r) => num(r.ps)], ["P/B", (r) => num(r.pb)], ["Beta", (r) => num(r.beta)],
  ["Dividend yield", (r) => pct(r.dividendYield)], ["EPS growth next year", (r) => pct(r.epsGrowthNextYear)],
  ["Sales growth, 5y", (r) => pct(r.salesGrowth5y)], ["Return on equity", (r) => pct(r.roe)], ["Debt / equity", (r) => num(r.debtToEquity)],
  ["Short float", (r) => pct(r.shortFloat)], ["Insider ownership", (r) => pct(r.insiderOwn)], ["Institutional ownership", (r) => pct(r.instOwn)],
  ["Analyst target", (r) => (r.targetPrice == null ? "—" : `$${num(r.targetPrice)}`)], ["Analyst rating (1 buy, 5 sell)", (r) => num(r.analystRecom, 1)],
  ["Next earnings", (r) => esc(r.earningsDate || "—")],
];

export async function mountUniverseCard(target, symbol) {
  if (!target) return;
  let out;
  try { out = await api(`/api/data/ticker/${encodeURIComponent(symbol)}`); } catch { return; }
  if (!out?.row) return; // not in the stored universe (or no key yet): show nothing rather than an empty box
  const r = out.row;
  const shown = FIELDS.filter(([, f]) => f(r) !== "—");
  if (!shown.length) return;
  target.innerHTML = `<section class="panel universe-card" aria-label="Market data for ${esc(symbol)}">
    <p class="pf-sub">Market data</p>
    <dl class="universe-grid">${shown.map(([label, f]) => `<div><dt class="muted small">${esc(label)}</dt><dd>${f(r)}</dd></div>`).join("")}</dl>
    <p class="muted small">From Finviz${out.as_of ? `, as of ${esc(String(out.as_of).slice(0, 10))}` : ""}${out.stale ? " (the last saved pull)" : ""}. For PIF members only.</p>
  </section>`;
}
