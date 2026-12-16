// "Market data" strip on a ticker page: the Finviz fields stored for the stock (valuation, growth, ownership,
// street view), straight from the daily universe pull. Loads on its own so the page never waits on it.
// Server: routes/dataScreen.js (/api/data/ticker/:symbol).
import { ownershipPair, OVER_100_NOTE } from "../../ui/canonical.js";
import { esc, api, fmtCompact, safeUrl, fmtPctPts } from "../../shared.js";

const num = (n, d = 2) => (n == null ? "—" : Number(n).toFixed(d));
const pct = (n) => fmtPctPts(n == null ? null : Number(n), 2);
const FIELDS = [
  ["Market cap", (r) => (r.marketCap == null ? "—" : `$${fmtCompact(r.marketCap)}`)],
  ["P/E", (r) => num(r.pe, 1)], ["Forward P/E", (r) => num(r.forwardPe, 1)], ["PEG", (r) => num(r.peg)],
  ["P/S", (r) => num(r.ps)], ["P/B", (r) => num(r.pb)], ["Beta", (r) => num(r.beta)],
  ["Dividend yield", (r) => pct(r.dividendYield)], ["EPS growth next year", (r) => pct(r.epsGrowthNextYear)],
  ["Sales growth, 5y", (r) => pct(r.salesGrowth5y)], ["Return on equity", (r) => pct(r.roe)], ["Debt / equity", (r) => num(r.debtToEquity)],
  ["Short float", (r) => pct(r.shortFloat)], ["Insider ownership", (r) => pct(r.insiderOwn == null ? null : Math.min(100, r.insiderOwn))], ["Institutional ownership", (r) => pct(r.instOwn == null ? null : Math.min(100, r.instOwn))],
  ["Analyst target", (r) => (r.targetPrice == null ? "—" : `$${num(r.targetPrice)}`)], ["Analyst rating (1 buy, 5 sell)", (r) => num(r.analystRecom, 1)],
  ["Next earnings", (r) => esc(r.earningsDate || "—")],
];

const KIND = { insider: "Insider trade", congress: "Congress trade", material: "Material filing", stake: "5%+ holder filing", deal: "Tender offer", offering: "Offering", report: "Report", earnings: "Earnings" };
const src = (u, label) => (!u ? "" : String(u).startsWith("#") ? `<a href="${esc(u)}">${esc(label)}</a>` : `<a href="${safeUrl(u)}" target="_blank" rel="noopener">${esc(label)}<span class="sr-only"> (opens in a new tab)</span></a>`);

// Recent events and the agents' own briefs for this stock, each linked to its source or run.
function latestHtml(latest) {
  const ev = latest?.events || [], br = latest?.briefs || [], hl = latest?.headlines || [];
  // Finviz insider trades fill in only when the SEC collector has none for this stock.
  const fi = ev.some((e) => e.kind === "insider") ? [] : (latest?.insiders || []);
  if (!ev.length && !br.length && !hl.length && !fi.length) return "";
  return `<p class="pf-sub">Latest on this stock</p><ul class="small">
    ${br.map((b) => `<li><strong>Agent brief</strong> · ${esc(b.headline)} <span class="muted">${esc(String(b.createdAt || "").slice(0, 10))}</span> ${src(b.link, "Run")}</li>`).join("")}
    ${hl.map((h) => `<li><strong>News</strong> · ${esc(h.title)}${h.source ? ` <span class="muted">${esc(h.source)}</span>` : ""} ${src(h.url, "Read")}</li>`).join("")}
    ${fi.map((t) => `<li><strong>Insider trade</strong> · ${esc(t.owner)}${t.relationship ? ` (${esc(t.relationship)})` : ""} ${esc(t.transaction || "")}${t.shares ? ` ${Number(t.shares).toLocaleString()} shares` : ""}${t.valueUsd ? ` ($${fmtCompact(t.valueUsd)})` : ""} <span class="muted">${esc(t.day || "")}</span> ${src(t.url, "Form 4")}</li>`).join("")}
    ${ev.map((e) => `<li><strong>${esc(KIND[e.kind] || e.kind)}</strong> · ${esc(e.title)}${e.actor ? ` · ${esc(e.actor)}` : ""} <span class="muted">${esc(e.filedDate)}</span> ${src(e.url, "Source")}${e.internal ? ` <span class="badge badge-warn" title="Weak evidence, internal research only">internal</span>` : ""}</li>`).join("")}</ul>`;
}

export async function mountUniverseCard(target, symbol) {
  if (!target) return;
  let out;
  try { out = await api(`/api/data/ticker/${encodeURIComponent(symbol)}`); } catch { return; }
  const r = out?.row;
  const shown = r ? FIELDS.filter(([, f]) => f(r) !== "—") : [];
  const latest = latestHtml(out?.latest);
  if (!shown.length && !latest) return; // nothing stored for this stock: show nothing rather than an empty box
  target.innerHTML = `<section class="panel universe-card" aria-label="Stored data for ${esc(symbol)}">
    ${shown.length ? `<p class="pf-sub">Market data</p>
    <dl class="universe-grid">${shown.map(([label, f]) => `<div><dt class="muted small">${esc(label)}</dt><dd>${f(r)}</dd></div>`).join("")}</dl>
    ${r && ownershipPair(r.insiderOwn / 100, r.instOwn / 100).over ? `<p class="muted small">${OVER_100_NOTE}</p>` : ""}
    <p class="muted small">From Finviz${out.as_of ? `, as of ${esc(String(out.as_of).slice(0, 10))}` : ""}${out.stale ? " (the last saved pull)" : ""}. For PIF members only.</p>` : ""}
    ${latest}
  </section>`;
}
