// Market overview: how each sector is doing and the biggest movers, from the screener universe.
// Route #/market. Server: routes/dataScreen.js (/api/data/market).
import { esc, api, pageHead, skeleton, errorState } from "../shared.js";

export const title = "Market overview";

const money = (n) => (n == null ? "—" : n >= 1e12 ? `$${(n / 1e12).toFixed(2)}T` : n >= 1e9 ? `$${(n / 1e9).toFixed(0)}B` : `$${(n / 1e6).toFixed(0)}M`);
const pct = (n) => (n == null ? "—" : `${n > 0 ? "+" : ""}${n.toFixed(2)}%`);
const tone = (n) => (n == null || n === 0 ? "" : n > 0 ? "pos" : "neg");

function sectors(list) {
  return `<h2>Sectors</h2><div class="table-wrap"><table class="data-table"><thead><tr>
    <th class="left">Sector</th><th class="num">Stocks</th><th class="num">Market cap</th><th class="num">Up / down</th><th class="num">Change (cap-weighted)</th>
  </tr></thead><tbody>${list.map((s) => `<tr>
    <th scope="row" class="left"><a href="#/screen?sector=${encodeURIComponent(s.sector)}">${esc(s.sector)}</a></th>
    <td class="num" data-label="Stocks">${s.count}</td><td class="num" data-label="Market cap">${money(s.marketCap)}</td>
    <td class="num" data-label="Up / down">${s.up} / ${s.down}</td><td class="num ${tone(s.changePct)}" data-label="Change">${pct(s.changePct)}</td>
  </tr>`).join("")}</tbody></table></div>`;
}

function movers(heading, list) {
  return `<h2>${heading}</h2><div class="table-wrap"><table class="data-table"><thead><tr>
    <th class="left">Ticker</th><th class="left">Company</th><th class="num">Price</th><th class="num">Change</th><th class="num">Market cap</th>
  </tr></thead><tbody>${list.map((r) => `<tr>
    <th scope="row" class="left"><a href="#/research/${encodeURIComponent(r.symbol)}">${esc(r.symbol)}</a></th>
    <td class="left">${esc(r.name || "")}</td><td class="num" data-label="Price">${r.price == null ? "—" : `$${r.price.toFixed(2)}`}</td>
    <td class="num ${tone(r.changePct)}" data-label="Change">${pct(r.changePct)}</td><td class="num" data-label="Market cap">${money(r.marketCap)}</td>
  </tr>`).join("")}</tbody></table></div>`;
}

export async function mount(container) {
  container.innerHTML = pageHead("Market overview", "Sector breadth and the biggest movers across the whole market.") + `<div class="page-pad">${skeleton("rows", { rows: 6 })}</div>`;
  const body = container.querySelector(".page-pad");
  let out;
  try { out = await api("/api/data/market"); }
  catch (err) { body.innerHTML = errorState({ title: "Couldn't load the market overview.", detail: err.message }); return; }
  if (!out.breadth.total) {
    body.innerHTML = `<p class="muted">${out.configured ? "No market data yet." : "The market overview needs the Finviz key (FINVIZ_API_TOKEN) on the server, and none has been pulled yet."}</p>`;
    return;
  }
  const note = out.source === "snapshot" ? `Showing the last saved pull${out.as_of ? ` (${esc(out.as_of.slice(0, 16).replace("T", " "))} UTC)` : ""}${out.error ? ", because the live pull failed" : ""}.` : "Live from Finviz.";
  body.innerHTML = `<p class="muted small">${note} ${out.breadth.up} stocks up, ${out.breadth.down} down, of ${out.breadth.total}. Data is for PIF members only.</p>`
    + sectors(out.sectors) + movers("Biggest gainers (over $2B)", out.gainers) + movers("Biggest losers (over $2B)", out.losers);
}
