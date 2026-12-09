import { esc, api, fmtPct, signed, pageHead, subTabs, errorState, bindRetry, skeleton } from "../shared.js";
import { sourceLine, outage } from "../ui/states.js";
import { IDEAS_TABS } from "./screener.js";

export const title = "Forced sellers";

export async function mount(container) {
  container.innerHTML = subTabs(IDEAS_TABS, "#/forced-sellers") + skeleton("rows", { label: "Checking year-to-date returns and recent 8-K filings" });
  let r;
  try {
    r = await api("/api/forced-sellers");
  } catch (err) {
    container.innerHTML = subTabs(IDEAS_TABS, "#/forced-sellers") + pageHead("Forced sellers") + errorState({ title: "Couldn't load this feed.", detail: err.message, retryId: "page" });
    bindRetry(container, "page", () => mount(container));
    return;
  }
  const noData = r.checked > 0 && r.failed >= r.checked;
  const links = [{ label: "EDGAR 8-K search", href: "https://www.sec.gov/edgar/search/#/forms=8-K" }, { label: "Finviz losers", href: "https://finviz.com/screener.ashx?v=111&s=ta_toplosers" }];
  container.innerHTML = `
    ${subTabs(IDEAS_TABS, "#/forced-sellers")}
    ${pageHead("Forced-seller opportunities", "Mechanical selling pressure unrelated to fundamentals, across holdings and the watchlist. A watchlist feed, not a recommendation.")}
    ${sourceLine("Yahoo Finance prices and SEC EDGAR 8-Ks", r.asOf, { links })}
    ${noData ? outage("Yahoo Finance and SEC EDGAR", { retryId: "page", detail: "None of the names could be checked, so the lists below are not results." }) : ""}
    <div class="tab-grid">
      <section class="panel span-full" aria-labelledby="tl-h">
        <div class="panel-head"><h3 id="tl-h">Tax-loss candidates</h3><span class="muted small">Down ≥20% YTD, screened only in November/December</span></div>
        ${!r.inSeason ? `<p class="muted small">Not currently screened: this list only runs in November and December, when tax-loss selling actually happens.</p>` : noData ? `<p class="muted small">Not available.</p>` : r.taxLoss.length ? `
          <ul class="link-list">${r.taxLoss.map((t) => `<li><a class="symbol-cell" href="#/research/${encodeURIComponent(t.symbol)}">${esc(t.symbol)}</a> ${t.owned ? `<span class="badge badge-owned">Owned</span>` : `<span class="badge badge-watch">Watching</span>`} (${signed(t.ytdReturnPct, fmtPct(t.ytdReturnPct))} YTD)</li>`).join("")}</ul>`
          : `<p class="muted small">No holdings or watchlist names are down 20%+ YTD right now.</p>`}
        <p class="muted small">Names sold for tax-loss harvesting in December have a documented tendency to rebound in January (the "January effect"). Not a guarantee, and this isn't advice to buy or hold through the drop.</p>
      </section>
      <section class="panel span-full" aria-labelledby="so-h">
        <h3 id="so-h">Recent spin-offs</h3>
        ${noData ? `<p class="muted small">Not available.</p>` : r.spinoffs.length ? `
          <ul class="link-list">${r.spinoffs.map((s) => `<li><a class="symbol-cell" href="#/research/${encodeURIComponent(s.symbol)}">${esc(s.symbol)}</a> ${s.owned ? `<span class="badge badge-owned">Owned</span>` : `<span class="badge badge-watch">Watching</span>`}: ${esc(s.description)} (filed ${esc(s.filingDate)})</li>`).join("")}</ul>`
          : `<p class="muted small">No recent 8-K spin-off disclosures found among holdings/watchlist.</p>`}
        <p class="muted small">Spin-offs can create mechanical selling in the new shares as index funds and mandate-mismatched holders dump a security they weren't built to hold.</p>
      </section>
      <section class="panel span-full" aria-labelledby="id-h">
        <h3 id="id-h">Index deletions</h3>
        <p class="muted small">${esc(r.indexDeletions.reason)}</p>
      </section>
    </div>`;
  bindRetry(container, "page", () => mount(container));
}
