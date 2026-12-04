// Daily Pitzer briefing: how the fund's names moved, new filings and insider or congress trades on them, and what is
// waiting for a decision. Built by code from stored data; every line links to where it came from.
import { esc, api, safeUrl, pageHead, skeleton, errorState } from "../shared.js";

export const title = "Daily briefing";

const pct = (n) => (n == null ? "—" : `${n > 0 ? "+" : ""}${n.toFixed(2)}%`);
const tone = (n) => (n == null || n === 0 ? "" : n > 0 ? "pos" : "neg");
const link = (u, label) => (u ? (String(u).startsWith("#") ? `<a href="${esc(u)}">${esc(label)}</a>` : `<a href="${safeUrl(u)}" target="_blank" rel="noopener">${esc(label)}<span class="sr-only"> (opens in a new tab)</span></a>`) : "");
const KIND = { insider: "Insider trade", congress: "Congress trade", material: "Material filing", stake: "5%+ holder filing", deal: "Tender offer", offering: "Securities offering" };

function moversPanel(b) {
  if (!b.movers.length) return `<p class="muted">None of the fund's or watchlist names moved 2% or more in the last stored pull.</p>`;
  return `<div class="table-wrap"><table class="data-table"><thead><tr><th class="left">Ticker</th><th class="left">Company</th><th class="num">Price</th><th class="num">Change</th><th class="left">Source</th></tr></thead><tbody>${b.movers.map((m) => `<tr>
    <th scope="row" class="left"><a href="#/research/${encodeURIComponent(m.symbol)}">${esc(m.symbol)}</a>${m.owned ? ` <span class="badge">held</span>` : ""}</th><td class="left">${esc(m.name || "")}</td>
    <td class="num" data-label="Price">${m.price == null ? "—" : `$${m.price.toFixed(2)}`}</td><td class="num ${tone(m.changePct)}" data-label="Change">${pct(m.changePct)}</td>
    <td class="left small"><a href="#/market">Market data</a></td></tr>`).join("")}</tbody></table></div>`;
}

function eventsPanel(b) {
  if (!b.events.length) return `<p class="muted">No new filings, insider trades or congress trades on the fund's or watchlist names in the last few days.</p>`;
  return `<ul class="brief-list">${b.events.map((e) => `<li><a class="symbol-cell" href="#/research/${encodeURIComponent(e.ticker)}">${esc(e.ticker)}</a>${e.owned ? ` <span class="badge">held</span>` : ""}
    <strong>${esc(KIND[e.kind] || e.kind)}</strong> · ${esc(e.title)}${e.actor ? ` · ${esc(e.actor)}` : ""} <span class="muted small">filed ${esc(e.filedDate)}</span> ${link(e.link, "Source")}${e.internal ? ` <span class="badge badge-warn" title="Congress trades are weak evidence and for internal research only">internal</span>` : ""}</li>`).join("")}</ul>`;
}

function exposurePanel(b) {
  const x = b.exposure;
  if (!x) return `<p class="muted">No holdings are recorded yet.</p>`;
  return `<div class="trace-tiles">
    <div class="trace-tile"><span class="muted small">Largest position</span><strong>${esc(x.largest.symbol)} ${x.largest.weightPct.toFixed(1)}%</strong></div>
    <div class="trace-tile"><span class="muted small">Top 5 positions</span><strong>${x.top5Pct.toFixed(0)}%</strong><span class="muted small">of invested value</span></div>
    <div class="trace-tile"><span class="muted small">Like this many equal positions</span><strong>${x.effectivePositions.toFixed(1)}</strong><span class="muted small">of ${x.positions} held</span></div>
  </div>
  <p class="small">${x.sectors.map((s) => `${esc(s.sector)} ${s.weightPct.toFixed(0)}%`).join(" · ")}</p>
  <p class="muted small">Sectors come from the stored Finviz data. Returns against the S&amp;P 500 are on <a href="#/performance">Performance</a>, drawdowns and scenarios on <a href="#/risk">Risk</a>, limits on <a href="#/allocation">Allocation</a>.</p>`;
}

function waitingPanel(b) {
  const w = b.waiting, parts = [];
  if (w.proposalCount) parts.push(`<p><strong>${w.proposalCount}</strong> agent proposal${w.proposalCount === 1 ? "" : "s"} waiting for approval. <a href="#/agents">Review them</a></p><ul class="small">${w.proposals.map((p) => `<li>${esc(p.kind)}: ${esc(p.title)}</li>`).join("")}</ul>`);
  if (w.pitches.length) parts.push(`<p>Pitches open for a vote:</p><ul class="small">${w.pitches.map((p) => `<li><a href="${esc(p.link)}">${esc(p.symbol ? `${p.symbol}: ` : "")}${esc(p.title)}</a></li>`).join("")}</ul>`);
  if (b.dataChecksFailing.length) parts.push(`<p class="notice small">Data checks failing: ${b.dataChecksFailing.map(esc).join("; ")}.</p>`);
  return parts.length ? parts.join("") : `<p class="muted">Nothing is waiting on you.</p>`;
}

export async function mount(container) {
  container.innerHTML = pageHead("Daily briefing", "What moved in the fund's names, what landed on them, and what needs a decision.") + `<div class="page-pad">${skeleton("rows", { rows: 6 })}</div>`;
  const body = container.querySelector(".page-pad");
  let b;
  try { b = await api("/api/fund/briefing"); }
  catch (err) { body.innerHTML = errorState({ title: "Couldn't load the briefing.", detail: err.message }); return; }
  const note = b.asOf ? `Market data from the pull of ${esc(String(b.asOf).slice(0, 16).replace("T", " "))} UTC${b.stale ? " (stale)" : ""}.` : "No market data has been pulled yet.";
  body.innerHTML = `<p class="muted small">${note}${b.breadth ? ` ${b.breadth.up} stocks up and ${b.breadth.down} down across the market.` : ""} For PIF members only.</p>
    <h2>Movers in our names</h2>${moversPanel(b)}
    <h2>New on our names</h2>${eventsPanel(b)}
    <h2>How the fund is built</h2>${exposurePanel(b)}
    <h2>Waiting on you</h2>${waitingPanel(b)}`;
}
