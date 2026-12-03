// Stock screener over the whole market (Finviz Elite when the key is set; otherwise the last saved pull).
// Route #/screen. Server: routes/dataScreen.js. Rows link to the research page.
import { esc, api, pageHead, skeleton, errorState } from "../shared.js";

export const title = "Screener";

const SECTORS = ["Technology", "Healthcare", "Financial", "Energy", "Utilities", "Industrials", "Consumer Cyclical", "Consumer Defensive", "Basic Materials", "Real Estate", "Communication Services"];
const money = (n) => (n == null ? "—" : n >= 1e12 ? `$${(n / 1e12).toFixed(2)}T` : n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(0)}M` : `$${n.toLocaleString()}`);
const pct = (n) => (n == null ? "—" : `${n > 0 ? "+" : ""}${n.toFixed(2)}%`);
const n1 = (n) => (n == null ? "—" : n.toFixed(1));

function form(f) {
  const opt = (v, label, cur) => `<option value="${esc(v)}" ${String(cur ?? "") === String(v) ? "selected" : ""}>${esc(label)}</option>`;
  return `<form class="toolbar screen-form" id="screen-form">
    <label>Size <select name="marketCap">${opt("", "Any", f.marketCap)}${["mega", "large", "mid", "small", "micro"].map((c) => opt(c, c[0].toUpperCase() + c.slice(1), f.marketCap)).join("")}</select></label>
    <label>Sector <select name="sector">${opt("", "Any", f.sector)}${SECTORS.map((s) => opt(s, s, f.sector)).join("")}</select></label>
    <label>P/E under <input name="peMax" type="number" min="1" max="100" step="1" value="${esc(f.peMax ?? "")}" placeholder="any"></label>
    <label>Dividend yield over (%) <input name="dividendYieldMin" type="number" min="0" max="15" step="0.5" value="${esc(f.dividendYieldMin ?? "")}" placeholder="any"></label>
    <button class="btn btn-sm" type="submit">Screen</button>
  </form>`;
}

function table(out) {
  if (!out.rows.length) {
    return out.configured
      ? `<p class="muted">No stocks matched.</p>`
      : `<p class="muted">The screener needs the Finviz key (FINVIZ_API_TOKEN) on the server, and none has been pulled yet.</p>`;
  }
  return `<div class="table-wrap"><table class="data-table"><thead><tr>
    <th class="left">Ticker</th><th class="left">Company</th><th class="left">Sector</th><th class="num">Market cap</th><th class="num">P/E</th><th class="num">Price</th><th class="num">Change</th><th class="num">Div yield</th>
  </tr></thead><tbody>${out.rows.map((r) => `<tr>
    <th scope="row" class="left"><a href="#/research/${encodeURIComponent(r.symbol)}">${esc(r.symbol)}</a></th>
    <td class="left">${esc(r.name || "")}</td><td class="left">${esc(r.sector || "")}</td>
    <td class="num" data-label="Market cap">${money(r.marketCap)}</td><td class="num" data-label="P/E">${n1(r.pe)}</td>
    <td class="num" data-label="Price">${r.price == null ? "—" : `$${r.price.toFixed(2)}`}</td><td class="num" data-label="Change">${pct(r.changePct)}</td>
    <td class="num" data-label="Div yield">${r.dividendYield == null ? "—" : `${r.dividendYield.toFixed(2)}%`}</td>
  </tr>`).join("")}</tbody></table></div>`;
}

async function run(container, filters) {
  const body = container.querySelector(".page-pad");
  body.innerHTML = skeleton("rows", { rows: 6 });
  const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v !== "" && v != null)).toString();
  let out;
  try { out = await api(`/api/data/screen${qs ? `?${qs}` : ""}`); }
  catch (err) { body.innerHTML = errorState({ title: "Couldn't run the screen.", detail: err.message }); return; }
  const note = out.source === "snapshot" ? `Showing the last saved pull${out.as_of ? ` (${esc(out.as_of.slice(0, 16).replace("T", " "))} UTC)` : ""}${out.error ? ", because the live pull failed" : ""}.` : out.source === "finviz" ? "Live from Finviz." : "";
  body.innerHTML = `${note ? `<p class="muted small">${note} Data is for PIF members only.</p>` : ""}${table(out)}`;
}

export async function mount(container) {
  const params = Object.fromEntries(new URLSearchParams(location.hash.split("?")[1] || ""));
  container.innerHTML = pageHead("Screener", "Every listed stock, filtered. Click a ticker to open its research page.")
    + form(params) + `<div class="page-pad"></div>`;
  container.querySelector("#screen-form").addEventListener("submit", (e) => {
    e.preventDefault();
    run(container, Object.fromEntries(new FormData(e.target)));
  });
  await run(container, params);
}
