// Stock screener over the whole market (Finviz Elite when the key is set; otherwise the last saved pull).
// Route #/screen. Server: routes/dataScreen.js. Rows link to the research page.
import { esc, api, pageHead, skeleton, errorState, toast, can, subTabs } from "../shared.js";
import { IDEAS_TABS } from "./screener.js";

export const title = "Stock screener";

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
  </form>
  <div class="toolbar screen-views" id="screen-views"></div>`;
}

// Shown when no market data is stored yet (screener and market overview). Says when it fills in, and lets an
// admin run the Finviz pull right away instead of waiting for the after-close job.
export function noDataYet(configured) {
  const when = configured
    ? "No market data has been pulled yet. The daily pull runs on weekdays after the US market closes (about 5 PM Eastern) and fills this in."
    : "No market data yet. It needs the Finviz key (FINVIZ_API_TOKEN) on the server; once that is set, the daily pull runs on weekdays after the US market closes (about 5 PM Eastern).";
  const admin = can("admin")
    ? `<p><button class="btn btn-sm" type="button" data-pull-now>Pull market data now</button> <a class="small" href="#/data-health">Data health</a></p><p class="muted small" data-pull-status role="status"></p>`
    : `<p class="muted small">An admin can also run the pull now from this page.</p>`;
  return `<div class="empty-state"><p class="muted">${when}</p>${admin}</div>`;
}

// Wires the "Pull market data now" button inside `root`; reloads the page when the pull finishes.
export function bindPullNow(root, onDone) {
  const btn = root.querySelector("[data-pull-now]");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    const status = root.querySelector("[data-pull-status]");
    btn.disabled = true;
    if (status) status.textContent = "Pulling every listed stock from Finviz. This can take a minute.";
    try {
      const out = await api("/api/admin/universe/pull", { method: "POST" });
      toast(`Pulled ${out.rows} stocks.`, { type: "success" });
      onDone();
    } catch (err) {
      btn.disabled = false;
      if (status) status.textContent = `The pull failed: ${err.message}`;
    }
  });
}

function table(out) {
  if (!out.rows.length) {
    return out.filtered ? `<p class="muted">No stocks matched these filters.</p>` : noDataYet(out.configured);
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
  const filtered = Object.values(filters).some((v) => v !== "" && v != null);
  const body = container.querySelector(".page-pad");
  body.innerHTML = skeleton("rows", { rows: 6 });
  const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v !== "" && v != null)).toString();
  let out;
  try { out = await api(`/api/data/screen${qs ? `?${qs}` : ""}`); }
  catch (err) { body.innerHTML = errorState({ title: "Couldn't run the screen.", detail: err.message }); return; }
  const note = out.source === "snapshot" ? `Showing the last saved pull${out.as_of ? ` (${esc(out.as_of.slice(0, 16).replace("T", " "))} UTC)` : ""}${out.error ? ", because the live pull failed" : ""}.` : out.source === "finviz" ? "Live from Finviz." : "";
  out.filtered = filtered;
  body.innerHTML = `${note ? `<p class="muted small">${note} Data is for PIF members only.</p>` : ""}${table(out)}`;
  bindPullNow(body, () => run(container, filters));
}

const query = (filters) => new URLSearchParams(Object.entries(filters).filter(([, v]) => v !== "" && v != null)).toString();

// Saved views: pick one to apply it, save the current filters under a name, delete your own.
async function views(container) {
  const box = container.querySelector("#screen-views");
  let list = [];
  try { list = (await api("/api/data/screen-views")).views; } catch { box.innerHTML = ""; return; }
  box.innerHTML = `<label>Saved views <select id="view-pick"><option value="">Choose a view</option>${list.map((v) => `<option value="${v.id}">${esc(v.name)}${v.author ? ` (${esc(v.author)})` : ""}</option>`).join("")}</select></label>
    <button class="btn btn-sm btn-ghost" type="button" id="view-del" hidden>Delete view</button>
    <input id="view-name" type="text" maxlength="60" placeholder="Name for a new view" aria-label="Name for a new view">
    <button class="btn btn-sm btn-ghost" type="button" id="view-save">Save current filters</button>`;
  const pick = box.querySelector("#view-pick"), del = box.querySelector("#view-del");
  pick.addEventListener("change", () => {
    const v = list.find((x) => String(x.id) === pick.value);
    del.hidden = !v?.mine;
    if (v) location.hash = `#/screen?${query(v.filters)}`;
  });
  del.addEventListener("click", async () => {
    try { await api(`/api/data/screen-views/${encodeURIComponent(pick.value)}`, { method: "DELETE" }); toast("View deleted.", { type: "success" }); } catch (err) { toast(err.message, { type: "error" }); }
    views(container);
  });
  box.querySelector("#view-save").addEventListener("click", async () => {
    const filters = Object.fromEntries(new FormData(container.querySelector("#screen-form")));
    const name = box.querySelector("#view-name").value.trim();
    if (!name) { toast("Type a name for the view first.", { type: "error" }); return; }
    try { await api("/api/data/screen-views", { method: "POST", body: JSON.stringify({ name, filters }) }); toast("View saved.", { type: "success" }); } catch (err) { toast(err.message, { type: "error" }); }
    views(container);
  });
}

export async function mount(container) {
  const params = Object.fromEntries(new URLSearchParams(location.hash.split("?")[1] || ""));
  container.innerHTML = subTabs(IDEAS_TABS, "#/screen") + pageHead("Stock screener", "Every listed stock, filtered. Click a ticker to open its research page.")
    + form(params) + `<div class="page-pad"></div>`;
  container.querySelector("#screen-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const filters = Object.fromEntries(new FormData(e.target));
    history.replaceState(null, "", `#/screen${query(filters) ? `?${query(filters)}` : ""}`);   // keeps the filters in a shareable link
    run(container, filters);
  });
  views(container);
  await run(container, params);
}
