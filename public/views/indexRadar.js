import { esc, api, fmtMoneyCompact, fmtRatio, pageHead, subTabs, errorState, bindRetry, skeleton } from "../shared.js";
import { sourceLine, outage } from "../ui/states.js";
import { MARKET_TABS } from "./insiders.js";

export const title = "Index radar";

export async function mount(container) {
  container.innerHTML = subTabs(MARKET_TABS, "#/index-radar") + skeleton("rows", { label: "Screening holdings and watchlist against S&P 500 criteria" });
  let r;
  try {
    r = await api("/api/index-radar");
  } catch (err) {
    container.innerHTML = subTabs(MARKET_TABS, "#/index-radar") + pageHead("Index radar") + errorState({ title: "Couldn't load the index radar.", detail: err.message, retryId: "page" });
    bindRetry(container, "page", () => mount(container));
    return;
  }
  const eligible = r.rows.filter((x) => x.eligible);
  const noData = r.rows.length > 0 && r.rows.every((x) => x.error || x.marketCap == null);
  const links = [{ label: "S&P index eligibility criteria", href: "https://www.spglobal.com/spdji/en/documents/methodologies/methodology-sp-us-indices.pdf" }, { label: "EDGAR company search", href: "https://www.sec.gov/edgar/search/" }];
  container.innerHTML = `
    ${subTabs(MARKET_TABS, "#/index-radar")}
    ${pageHead("Index event radar", "An approximate S&P 500 addition screen for holdings and watchlist names, plus Russell reconstitution dates.")}
    ${sourceLine("Yahoo Finance quotes and SEC EDGAR filings", r.asOf, { links })}
    ${noData ? outage("Yahoo Finance and SEC EDGAR", { retryId: "page", detail: "No company data came back for any name, so nothing could be screened. This is not a result." }) : ""}
    <section class="panel page-pad-panel" aria-labelledby="russ-h">
      <h3 id="russ-h">Russell reconstitution</h3>
      <p class="small">${r.russellReconstitution.map(esc).join(" · ") || "No upcoming date computed."}. Effective the last Friday of June each year.</p>
    </section>
    <section class="panel page-pad-panel" aria-labelledby="sp-h">
      <div class="panel-head"><h3 id="sp-h">S&amp;P 500 addition screen</h3><span class="muted small">${noData ? "Not available" : `${eligible.length} of ${r.rows.length} pass the screen`}</span></div>
      <div class="table-scroll"><table class="mini-table">
        <thead><tr><th scope="col">Ticker</th><th scope="col" class="num">Market cap</th><th scope="col" class="num">Public float</th><th scope="col">Screen</th><th scope="col">Why</th></tr></thead>
        <tbody>${r.rows.map((x) => x.error ? `
          <tr><th scope="row"><a class="symbol-cell" href="#/research/${encodeURIComponent(x.symbol)}">${esc(x.symbol)}</a></th><td colspan="4" class="muted small">No data</td></tr>` : `
          <tr>
            <th scope="row"><a class="symbol-cell" href="#/research/${encodeURIComponent(x.symbol)}">${esc(x.symbol)}</a></th>
            <td class="num">${fmtMoneyCompact(x.marketCap)}</td>
            <td class="num">${x.publicFloatPct != null ? fmtRatio(x.publicFloatPct) : "—"}</td>
            <td>${x.eligible ? `<span class="tone-good">Passes</span>` : `<span class="muted">Fails</span>`}</td>
            <td class="small muted">${esc(x.reasons[0] || "")}</td>
          </tr>`).join("")}</tbody>
      </table></div>
      <p class="muted small">Approximate criteria only: S&P's index committee also weighs sector balance, liquidity and judgment calls this screen can't replicate. Research on the index-inclusion effect finds most of the historical price "pop" has moved to the pre-announcement run-up window, since the original effect became well known and arbitraged.</p>
    </section>`;
  bindRetry(container, "page", () => mount(container));
}
