// FD-13 peer valuation strip on the research Overview: P/E, EV/EBITDA, P/S and growth for the stock against 4 to 6
// sector peers from the stored screener pull (server: lib/peers.js, license filter applied there). Loads on its own.
import { esc, api } from "../../shared.js";
import { sourceLine } from "../../ui/states.js";

const x = (v) => (Number.isFinite(v) ? `${v.toFixed(1)}×` : "—");
const p = (v) => (Number.isFinite(v) ? `${v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}%` : "—");
const cap = (v) => (Number.isFinite(v) ? (v >= 1e12 ? `$${(v / 1e12).toFixed(2)}T` : v >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : `$${(v / 1e6).toFixed(0)}M`) : "—");
const prem = (v) => (Number.isFinite(v) ? `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v * 100).toFixed(0)}% vs peer median` : "");

export async function mountPeerStrip(target, symbol) {
  if (!target) return;
  let d;
  try { d = await api(`/api/peers/${encodeURIComponent(symbol)}`); } catch { return; }
  if (!d.ok) { target.innerHTML = `<section class="panel peer-strip" aria-label="Peer valuation"><p class="pf-sub">Peer valuation</p><p class="muted small">${esc(d.reason || "Not available.")}</p></section>`; return; }
  const row = (l, cls = "") => `<tr class="${cls}"><td><a href="#/research/${encodeURIComponent(l.symbol)}">${esc(l.symbol)}</a> <span class="muted small">${esc(l.name || "")}</span></td><td class="num">${cap(l.marketCap)}</td><td class="num">${x(l.pe)}</td><td class="num" title="Not in the stored screener data">—</td><td class="num">${x(l.ps)}</td><td class="num">${p(l.salesGrowth)}</td><td class="num">${p(l.epsGrowthNextYear)}</td></tr>`;
  target.innerHTML = `<section class="panel peer-strip" aria-label="Peer valuation">
    <p class="pf-sub">Peer valuation <span class="muted small">${esc(d.sector)}${d.basis === "industry" ? ` · ${esc(d.industry)}` : ""} · Similar size, same ${esc(d.basis)}</span></p>
    <div class="table-wrap"><table class="data-table"><caption class="sr-only">${esc(symbol)} against sector peers</caption>
      <thead><tr><th>Company</th><th class="num">Market cap</th><th class="num">P/E</th><th class="num">EV/EBITDA</th><th class="num">P/S</th><th class="num">Sales growth (qtr, y/y)</th><th class="num">EPS growth next year</th></tr></thead>
      <tbody>${row(d.me, "me-row")}${d.peers.map((l) => row(l)).join("")}
      <tr class="muted"><td>Peer median</td><td></td><td class="num">${x(d.medians.pe)}</td><td class="num">—</td><td class="num">${x(d.medians.ps)}</td><td class="num">${p(d.medians.salesGrowth)}</td><td class="num">${p(d.medians.epsGrowthNextYear)}</td></tr></tbody></table></div>
    <p class="small">${[d.premium.pe != null ? `P/E ${esc(prem(d.premium.pe))}` : "", d.premium.ps != null ? `P/S ${esc(prem(d.premium.ps))}` : ""].filter(Boolean).join(" · ")}</p>
    <p class="muted small">EV/EBITDA is not in the stored screener data, so it is left blank rather than estimated. ${esc(d.note)}
      <a href="#/compare/${[d.symbol, ...d.peers.slice(0, 4).map((l) => l.symbol)].map(encodeURIComponent).join(",")}">Compare with these peers</a></p>
    ${sourceLine(d.source, d.asOf)}</section>`;
}
