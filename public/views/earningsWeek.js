// Earnings week pack (E5, FD-21): holdings and watchlist names reporting in the next 7 days on one printable page.
// Server: routes/earningsReview.js (GET /api/earnings/week). Also exports the reaction-history table (FD-17) used on
// research pages. Nothing here changes data.
import { esc, api, fmtUSD, pageHead, subTabs, errorState, bindRetry, skeleton, emptyState } from "../shared.js";
import { MARKET_TABS } from "./insiders.js";

export const title = "Earnings week";

const MINUS = "−";
const pct = (n, d = 1) => (Number.isFinite(n) ? `${n < 0 ? MINUS : n > 0 ? "+" : ""}${Math.abs(n * 100).toFixed(d)}%` : "—");
const pct100 = (n, d = 1) => (Number.isFinite(n) ? `${n < 0 ? MINUS : ""}${Math.abs(n).toFixed(d)}%` : "—");
const num = (n, d = 2) => (Number.isFinite(n) ? Number(n).toLocaleString("en-US", { maximumFractionDigits: d }) : "—");
const day = (iso) => (iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }) : "—");
const HOUR = { bmo: "before the open", amc: "after the close", dmh: "during the day" };

// The reaction-history table (FD-17). r = the /api/research/:symbol/earnings-history answer (or a pack name's `reaction`).
export function reactionTable(r, { compact = false } = {}) {
  if (!r.available) return `<p class="muted small">${esc(r.reason || "Not available.")}</p>`;
  if (!r.rows?.length) return `<p class="muted small">${esc(r.reason || "No past earnings dates with price data.")}</p>`;
  const s = r.summary || {};
  return `${s.n ? `<p class="small">Over ${s.n} reports: average move ${pct(s.avgMove1d)} (typical size ${pct100(s.avgAbsMove1d * 100)}), up ${s.up}, down ${s.down}${Number.isFinite(s.avgVs1d) ? `; ${pct(s.avgVs1d)} vs SPY on average` : ""}.</p>` : ""}
    <div class="table-scroll"><table class="mini-table"><caption class="sr-only">Price move after past earnings, against SPY</caption>
      <thead><tr><th scope="col" class="left">Reported</th><th scope="col" class="num">1 day</th><th scope="col" class="num">vs SPY</th><th scope="col" class="num">5 days</th><th scope="col" class="num">vs SPY</th></tr></thead>
      <tbody>${r.rows.map((x) => `<tr><th scope="row" class="left">${esc(x.date)}${x.timing === "assumed" ? ` <span class="muted small" title="No before/after-market flag, assumed after the close">*</span>` : ""}</th>
        <td class="num">${pct(x.move1d)}</td><td class="num">${pct(x.vs1d)}</td><td class="num">${pct(x.move5d)}</td><td class="num">${pct(x.vs5d)}</td></tr>`).join("")}</tbody></table></div>
    ${compact ? "" : `<p class="muted small">Source: ${esc(r.source || "Finnhub dates, Yahoo closes")}. ${esc(r.reason || "")} * = timing assumed.</p>`}`;
}

function nameCard(n) {
  const p = n.position;
  return `<article class="ew-card">
    <header><h3><a href="#/research/${encodeURIComponent(n.symbol)}">${esc(n.symbol)}</a> <span class="ew-date">${esc(day(n.date))}${n.hour ? `, ${esc(HOUR[n.hour] || n.hour)}` : ""}</span></h3>
      <span class="badge ${n.held ? "" : "badge-watch"}">${n.held ? "Held" : "Watchlist"}</span></header>
    <dl class="ew-facts">
      <div><dt>Position</dt><dd>${p ? `${num(p.shares, 4)} shares, ${fmtUSD(p.value, 0)}${Number.isFinite(p.weightPct) ? `, ${pct100(p.weightPct)} of the fund` : ""}${Number.isFinite(p.gainPct) ? `, ${pct100(p.gainPct)} vs cost` : ""}` : `<span class="muted">${n.held ? "Value unavailable" : "Not held"}</span>`}</dd></div>
      <div><dt>Consensus</dt><dd>${Number.isFinite(n.epsEstimate) ? `EPS ${num(n.epsEstimate)}` : "EPS —"}${Number.isFinite(n.revenueEstimate) ? `, revenue ${fmtUSD(n.revenueEstimate, 0)}` : ""}</dd></div>
    </dl>
    <h4>Last quarters</h4>
    ${n.lastQuarters.length ? `<table class="mini-table"><thead><tr><th scope="col" class="left">Reported</th><th scope="col" class="num">EPS</th><th scope="col" class="num">Estimate</th><th scope="col" class="num">Surprise</th></tr></thead><tbody>
      ${n.lastQuarters.map((q) => `<tr><th scope="row" class="left">${esc(q.date)}</th><td class="num">${num(q.epsActual)}</td><td class="num">${num(q.epsEstimate)}</td><td class="num">${pct100(q.surprisePct)}</td></tr>`).join("")}</tbody></table>` : `<p class="muted small">No past results returned.</p>`}
    <h4>Price reaction history</h4>${reactionTable(n.reaction, { compact: true })}
    <h4>Thesis KPIs to watch</h4>
    ${n.kpis.length ? `<ul class="ew-kpis">${n.kpis.map((k) => `<li>${esc(k.pillar)}${k.kpi ? ` <span class="muted">(${esc(k.kpi)})</span>` : ` <span class="muted">(no numeric KPI set)</span>`}${k.status && k.status !== "unknown" ? ` <span class="badge">${esc(k.status)}</span>` : ""}</li>`).join("")}</ul>` : `<p class="muted small">No thesis pillars written${n.held ? "" : " (not held)"}. <a href="#/research/${encodeURIComponent(n.symbol)}/thesis">Write one</a>.</p>`}
    <p class="ew-links no-print small">${n.links.map(([l, h]) => `<a href="${esc(h)}">${esc(l)}</a>`).join(" · ")}</p>
  </article>`;
}

export async function mount(container) {
  const head = subTabs(MARKET_TABS, "#/earnings-week");
  container.innerHTML = head + skeleton("rows", { label: "Loading earnings week" });
  try {
    const d = await api("/api/earnings/week");
    const body = !d.available ? errorState({ title: "Earnings dates aren't available.", detail: d.reason })
      : !d.names.length ? emptyState({ icon: "calendar", title: "Nothing reporting this week", body: d.reason || "No holdings or watchlist names report in the next 7 days." })
      : `${d.agenda.length ? `<section class="panel"><h3>On the agenda</h3><ul class="link-list">${d.agenda.map((a) => `<li>${esc(a.title)} <span class="muted small">${esc(a.detail)}</span></li>`).join("")}</ul>
          <p class="small no-print muted">${d.meeting ? `Latest meeting: <a href="#/meetings/${d.meeting.id}">${esc(d.meeting.title)}</a>. Refresh its agenda to add these.` : `<a href="#/meetings">Create a meeting</a> to put these on an agenda.`}</p></section>` : ""}
        ${d.names.map(nameCard).join("")}`;
    container.innerHTML = head + pageHead("Earnings week", `Holdings and watchlist names reporting ${day(d.from)} to ${day(d.to)}. Use Print for a one-page handout.`) + `
      <div class="ew-wrap"><p class="no-print"><button class="btn btn-ghost btn-sm" id="ewPrint">Print this page</button></p>
      <h2 class="print-only ew-print-title">Earnings week, ${esc(d.from)} to ${esc(d.to)}</h2>${body}</div>`;
    container.querySelector("#ewPrint")?.addEventListener("click", () => window.print());
  } catch (err) {
    container.innerHTML = head + errorState({ title: "Couldn't load the earnings pack.", detail: err.message, retryId: "page" });
    bindRetry(container, "page", () => mount(container));
  }
}
