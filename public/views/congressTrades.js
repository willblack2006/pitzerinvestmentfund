import { esc, api, safeUrl, pageHead, loading, errorBox, subTabs, bindRetry } from "../shared.js";
import { outage, sourceLine } from "../ui/states.js";
import { MARKET_TABS } from "./insiders.js";

export const title = "Congress trades";

const tone = (type) => (type === "Purchase" ? "tone-good" : /sale/i.test(type) ? "tone-bad" : "");

export function tradeRows(trades, { showTicker = true } = {}) {
  return trades.map((t) => `
    <tr>
      <td>${esc(t.tradeDate || "—")}</td>
      ${showTicker ? `<th scope="row"><a class="symbol-cell" href="#/research/${encodeURIComponent(t.ticker)}/ownership">${esc(t.ticker)}</a>${t.owned === false ? ` <span class="badge badge-watch">Watch</span>` : ""}</th>` : ""}
      <td>${esc(t.member)} <span class="muted small">${esc(t.district || t.chamber || "")}</span></td>
      <td><span class="${tone(t.type)}">${esc(t.type)}</span>${t.assetType === "option" ? ` <span class="muted small">(option)</span>` : ""}</td>
      <td class="num">${esc(t.amount)}</td>
      <td><a href="${safeUrl(t.url)}" target="_blank" rel="noopener">Filed ${esc(t.filingDate || "")}<span class="sr-only"> (opens the ${t.chamber === "Senate" ? "Senate eFD report" : "PDF on house.gov"} in a new tab)</span></a></td>
    </tr>`).join("");
}

export const EVIDENCE_NOTE = `Weak evidence: studies of trades after the 2012 STOCK Act find no average edge in members' trades. Members report trades up to 45 days after they happen, and only in value ranges. House rows are read from electronically filed PDFs and Senate rows from the eFD site's report pages, so a few with unusual layouts can be missed.`;

export async function mount(container) {
  container.innerHTML = subTabs(MARKET_TABS, "#/congress") + loading("Reading recent House and Senate transaction reports… the first load can take a minute.");
  let r;
  try {
    r = await api("/api/congress-trades");
  } catch (err) {
    container.innerHTML = subTabs(MARKET_TABS, "#/congress") + pageHead("Congress trades") + errorBox(`Could not load congressional trades: ${err.message}`);
    return;
  }
  const retry = () => mount(container);
  if (r.error) {
    container.innerHTML = subTabs(MARKET_TABS, "#/congress") + pageHead("Congress trades") + outage("The House and Senate disclosure sites", { retryId: "ct", detail: r.error });
    bindRetry(container, "ct", retry);
    return;
  }
  const senateBanner = r.senateError ? outage("The Senate disclosure site", { retryId: "ct", detail: `Senate trades are missing from the lists below. ${r.senateError}` }) : "";
  container.innerHTML = `
    ${subTabs(MARKET_TABS, "#/congress")}
    ${pageHead("Congress trades", `Trades reported by House and Senate members in the last ${r.days} days of filings, in names the fund owns or watches.`)}
    ${sourceLine("House Clerk and Senate eFD disclosures", r.asOf || r.fetchedAt || r.generatedAt)}
    ${senateBanner}
    <section class="panel page-pad-panel" aria-labelledby="ct-h">
      <div class="panel-head"><h3 id="ct-h">In our holdings &amp; watchlist</h3><span class="muted small">${r.filingCount} reports, ${r.tradeCount} stock and option trades read</span></div>
      ${r.matched.length ? `
        <div class="table-scroll"><table class="mini-table">
          <caption class="sr-only">House and Senate members' trades in fund holdings and watchlist names, newest first</caption>
          <thead><tr><th scope="col">Trade date</th><th scope="col">Ticker</th><th scope="col">Member</th><th scope="col">Type</th><th scope="col" class="num">Amount</th><th scope="col">Report</th></tr></thead>
          <tbody>${tradeRows(r.matched)}</tbody>
        </table></div>` : `<p class="muted small">${r.senateError ? "No House trades in the fund's names in this window (Senate not read)." : "No reported trades in the fund's holdings or watchlist in this window."}</p>`}
    </section>
    <section class="panel page-pad-panel" aria-labelledby="mt-h">
      <h3 id="mt-h">Most-traded tickers (all members)</h3>
      ${r.mostTraded.length ? `<p class="small">${r.mostTraded.map((m) => `<a class="symbol-cell" href="#/research/${encodeURIComponent(m.ticker)}">${esc(m.ticker)}</a> (${m.n})`).join(" · ")}</p>` : `<p class="muted small">${r.senateError ? "Not available" : "None"} in this window.</p>`}
      ${r.paperCount ? `<p class="muted small">${r.paperCount} paper-filed report(s) in this window are scanned images and can't be read.</p>` : ""}
      ${r.unreadable ? `<p class="muted small">${r.unreadable} report(s) couldn't be downloaded this time.</p>` : ""}
    </section>
    <p class="muted small page-pad">${EVIDENCE_NOTE}</p>`;
}
