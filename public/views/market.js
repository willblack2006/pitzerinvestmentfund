// Market overview: how each sector is doing and the biggest movers, from the screener universe.
// Route #/market. Server: routes/dataScreen.js (/api/data/market).
import { esc, api, pageHead, skeleton, errorState, subTabs } from "../shared.js";
import { MARKET_TABS } from "./insiders.js";
import { noDataYet, bindPullNow } from "./screen.js";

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
    <td class="num" data-label="Up / down">${s.up} / ${s.down}</td><td class="num ${tone(s.changePct)}" data-label="Change" style="${heat(s.changePct)}">${pct(s.changePct)}</td>
  </tr>`).join("")}</tbody></table></div>`;
}

// Heat-map shading: green or red background, stronger the further the sector is from flat (full at 3%).
function heat(n) {
  if (n == null) return "";
  const a = Math.min(Math.abs(n) / 3, 1) * 0.35;
  return `background:${n >= 0 ? `rgba(46,160,67,${a.toFixed(2)})` : `rgba(207,34,46,${a.toFixed(2)})`}`;
}

const RANGE_LABELS = { day: "Today", "1w": "1 week", "1m": "1 month", "3m": "3 months" };
function rangeBar(active) {
  return `<div class="range-bar" role="group" aria-label="Movers window">${Object.entries(RANGE_LABELS).map(([k, v]) =>
    `<button type="button" class="btn small${k === active ? " primary" : ""}" data-range="${k}" aria-pressed="${k === active}">${v}</button>`).join("")}</div>`;
}

function movers(heading, list, windowed) {
  if (!list.length) return `<h2>${heading}</h2><p class="muted small">None.</p>`;
  return `<h2>${heading}</h2><div class="table-wrap"><table class="data-table"><thead><tr>
    <th class="left">Ticker</th><th class="left">Company</th><th class="num">Price</th><th class="num">Change</th><th class="num">Market cap</th>
  </tr></thead><tbody>${list.map((r) => `<tr>
    <th scope="row" class="left"><a href="#/research/${encodeURIComponent(r.symbol)}">${esc(r.symbol)}</a></th>
    <td class="left">${esc(r.name || "")}</td><td class="num" data-label="Price">${r.price == null ? "—" : `$${r.price.toFixed(2)}`}</td>
    <td class="num ${tone(r.changePct)}" data-label="Change">${pct(r.changePct)}</td><td class="num" data-label="Market cap">${money(r.marketCap)}</td>
  </tr>`).join("")}</tbody></table></div>`;
}

export async function mount(container) {
  container.innerHTML = subTabs(MARKET_TABS, "#/market") + pageHead("Market overview", "Sector breadth and the biggest movers across the whole market.") + `<div class="page-pad">${skeleton("rows", { rows: 6 })}</div>`;
  const body = container.querySelector(".page-pad");
  let out;
  try { out = await api("/api/data/market"); }
  catch (err) { body.innerHTML = errorState({ title: "Couldn't load the market overview.", detail: err.message }); return; }
  if (!out.breadth.total) {
    body.innerHTML = noDataYet(out.configured);
    bindPullNow(body, () => mount(container));
    return;
  }
  const note = out.source === "snapshot" ? `Showing the last saved pull${out.as_of ? ` (${esc(out.as_of.slice(0, 16).replace("T", " "))} UTC)` : ""}${out.error ? ", because the live pull failed" : ""}.` : "Live from Finviz.";
  body.innerHTML = `<p class="muted small">${note} ${out.breadth.up} stocks up, ${out.breadth.down} down, of ${out.breadth.total}. Data is for PIF members only.</p>`
    + sectors(out.sectors) + rangeBar("day") + `<div id="moversBox"></div>`;
  const box = body.querySelector("#moversBox");
  const show = async (range) => {
    body.querySelectorAll("[data-range]").forEach((b) => { const on = b.dataset.range === range; b.classList.toggle("primary", on); b.setAttribute("aria-pressed", on); });
    if (range === "day") { box.innerHTML = movers("Biggest gainers today (over $2B)", out.gainers) + movers("Biggest losers today (over $2B)", out.losers); return; }
    box.innerHTML = skeleton("rows", { rows: 4 });
    try {
      const m = (await api(`/api/data/market?range=${range}`)).movers;
      box.innerHTML = m
        ? `<p class="muted small">${esc(m.from)} to ${esc(m.to)}, from stored daily history.</p>` + movers(`Biggest gainers, ${RANGE_LABELS[range]}`, m.gainers) + movers(`Biggest losers, ${RANGE_LABELS[range]}`, m.losers)
        : `<p class="muted">Not enough stored history for ${RANGE_LABELS[range]} yet. The daily pull builds it up one day at a time.</p>`;
    } catch (err) { box.innerHTML = errorState({ title: "Couldn't load movers.", detail: err.message }); }
  };
  body.querySelector(".range-bar").addEventListener("click", (e) => { const b = e.target.closest("[data-range]"); if (b) show(b.dataset.range); });
  show("day");
}
