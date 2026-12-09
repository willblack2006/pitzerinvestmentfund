// Shared "attention spike" panel for the Holdings, Watchlist and Related-to-our-holdings pages: volume
// z-score, opening gap and a news-coverage spike. Barber, Huang, Odean & Schwarz find
// attention-driven buying tends to underperform ~3% over the following week.
import { esc, api, skeleton, errorState, bindRetry } from "../shared.js";

export function crowdingPanelHtml(id) {
  return `
    <section class="panel page-pad-panel" aria-labelledby="${id}-h">
      <div class="panel-head"><h3 id="${id}-h">Attention spikes</h3><span class="muted small">Volume z-score, opening gap &amp; news-coverage spikes</span></div>
      <div id="${id}">${skeleton("rows", { rows: 4, label: "Checking volume, gaps and news coverage" })}</div>
    </section>`;
}

// `scopeOrSymbols` is either "holdings"/"watchlist"/"all", or an array of tickers (e.g. the
// related-to-holdings page's peer-suggested candidates, which aren't on the watchlist yet).
export async function loadCrowdingPanel(id, scopeOrSymbols) {
  const box = document.getElementById(id);
  if (!box) return;
  const query = Array.isArray(scopeOrSymbols) ? `symbols=${encodeURIComponent(scopeOrSymbols.join(","))}` : `scope=${scopeOrSymbols}`;
  let r;
  try {
    r = await api(`/api/crowding?${query}`);
  } catch (err) {
    box.innerHTML = errorState({ title: "Couldn't load attention data.", detail: err.message, retryId: "load" });
    bindRetry(box, "load", () => loadCrowdingPanel(id, scopeOrSymbols));
    return;
  }
  if (!document.getElementById(id)) return;
  const spikes = r.rows.filter((x) => x.score >= 30 && !x.error);
  if (!r.rows.length) { box.innerHTML = `<p class="small muted">No stocks to check yet.</p>`; return; }
  if (!spikes.length) { box.innerHTML = `<p class="small muted">No attention spikes across these ${r.rows.length} stocks right now.</p>`; return; }
  const item = (x) => `
      <li><a class="symbol-cell" href="#/research/${encodeURIComponent(x.symbol)}">${esc(x.symbol)}</a>
        <span class="badge ${x.score >= 60 ? "badge-danger" : "badge-warn"}">${esc(x.label)}</span>
        <div class="muted">${esc(x.reasons[0])}</div></li>`;
  const SHOW = 6;
  box.innerHTML = `
    <ul class="link-list small">${spikes.slice(0, SHOW).map(item).join("")}</ul>
    ${spikes.length > SHOW ? `<details class="small"><summary>Show the other ${spikes.length - SHOW}</summary><ul class="link-list small">${spikes.slice(SHOW).map(item).join("")}</ul></details>` : ""}
    <p class="muted small">A statistical tendency across many stocks, not a prediction for any one of these.</p>`;
}
