// E6 next tier pages: smart-money convergence (#/convergence), thesis KPI drift (#/thesis-drift), Fama-French
// regression (#/fama-french), data trust (#/data-trust).
// Server: routes/e6.js, routes/trust.js. All read-only. (The agent memory browser now lives at #/memory.)
import { esc, api, toast, pageHead, errorState, bindRetry, skeleton, emptyState, safeUrl } from "../shared.js";
import { sourceLine, fmtAsOf } from "../ui/states.js";
import { trustBadge } from "../ui/trust.js";

export const titles = { convergence: "Smart-money convergence", "thesis-drift": "Thesis KPI drift", "fama-french": "Fama-French factors", "data-trust": "Data trust" };
const DASH = "—";
const n2 = (v, d = 2) => (Number.isFinite(v) ? (v < 0 ? "−" : "") + Math.abs(v).toFixed(d) : DASH);
const pct = (v, d = 1) => (Number.isFinite(v) ? `${v < 0 ? "−" : ""}${Math.abs(v * 100).toFixed(d)}%` : DASH);
const usd = (v) => (Number.isFinite(v) ? `$${Math.round(v).toLocaleString("en-US")}` : DASH);
const day = (v) => (v ? esc(String(v).slice(0, 10)) : DASH);
const SRC = { insider: "Insiders", congress: "Congress", thirteenf: "13F" };

export async function mount(container, params = {}) {
  const kind = params.kind || "convergence";
  container.innerHTML = pageHead(titles[kind], "") + skeleton("rows", { label: "Loading" });
  try { await { convergence, "thesis-drift": drift, "fama-french": famaFrench, "data-trust": trust }[kind](container); }
  catch (err) {
    container.innerHTML = pageHead(titles[kind], "") + errorState({ title: "Couldn't load this.", detail: err.message, retryId: "page" });
    bindRetry(container, "page", () => mount(container, params));
  }
}

// ---- FD-15 ----
async function convergence(c) {
  let days = 90;
  const paint = async () => {
    const d = await api(`/api/signals/convergence?days=${days}`);
    c.innerHTML = pageHead(titles.convergence, "Tickers where at least two of insiders, Congress and 13F filers moved the same way. A lead to research, not a trade signal.",
      `<label class="small">Window <select id="cvDays">${[30, 60, 90, 180].map((x) => `<option value="${x}"${x === days ? " selected" : ""}>${x} days</option>`).join("")}</select></label>`)
      + sourceLine("SEC Form 4, House and Senate disclosures (members only), SEC 13F", d.asOf)
      + (d.rows.length ? d.rows.map((r) => `<section class="panel" aria-label="${esc(r.symbol)} ${esc(r.summary)}">
        <p><a class="symbol-cell" href="#/research/${encodeURIComponent(r.symbol)}"><strong>${esc(r.symbol)}</strong></a>
          <span class="badge ${r.direction === "buy" ? "badge-owned" : "badge-danger"}">${esc(r.summary)}</span>
          ${r.against.length ? `<span class="badge badge-warn" title="These sources point the other way">${esc(r.against.map((k) => SRC[k]).join(", "))} disagree</span>` : ""}
          ${r.internalEvidence ? `<span class="badge" title="Congress rows are licensed for PIF members only">members only</span>` : ""}</p>
        <ul class="e6-evidence small">${r.evidence.map((e) => `<li>${esc(SRC[e.source])} · ${esc(e.direction)} · ${esc(e.actor || "")}${e.amountUsd ? ` · ${usd(e.amountUsd)}` : ""} <span class="muted">filed ${day(e.date)}</span>${e.url ? ` <a href="${safeUrl(e.url)}" target="_blank" rel="noopener">Source</a>` : ""}</li>`).join("")}</ul></section>`).join("")
        : emptyState({ title: "No ticker has two sources agreeing in this window.", body: d.counts.events ? "Try a longer window." : "No insider or Congress trades are stored yet, so there is nothing to compare." }))
      + `<ul class="muted small">${d.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`;
    c.querySelector("#cvDays").addEventListener("change", (e) => { days = Number(e.target.value); paint().catch((err) => toast(err.message, { type: "error" })); });
  };
  await paint();
}

// ---- FD-18 ----
const FLAG = { breached: "Breached", near: "Near the line", drifting: "Drifting toward the line", stale: "Stale reading", no_reading: "No reading", on_track: "On track" };
async function drift(c) {
  const d = await api("/api/thesis-drift");
  c.innerHTML = pageHead(titles["thesis-drift"], "The latest value of each thesis KPI against what the thesis expected.")
    + sourceLine(d.source, d.asOf)
    + (d.rows.length ? `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Thesis KPI drift</caption><thead><tr><th>Ticker</th><th>KPI</th><th>Expected</th><th class="num">Latest</th><th>Flag</th><th>Moved</th><th>Checked</th></tr></thead><tbody>
      ${d.rows.map((r) => `<tr><td><a href="#/theses/${encodeURIComponent(r.symbol)}">${esc(r.symbol)}</a></td><td title="${esc(r.pillar)}">${esc(r.label)}</td><td>${esc(r.expected)}</td>
        <td class="num">${r.value == null ? DASH : esc(fmtKpi(r.value, r.unit))}</td><td class="e6-flag-${esc(r.flag)}">${esc(FLAG[r.flag] || r.flag)}${r.headroom != null ? ` <span class="muted small">(${pct(r.headroom, 0)} headroom)</span>` : ""}</td>
        <td>${r.trend === "toward_line" ? "Toward the line" : r.trend === "away_from_line" ? "Away from the line" : r.trend === "flat" ? "Flat" : DASH}</td><td>${day(r.checkedAt)}${r.ageDays != null ? ` <span class="muted small">${r.ageDays}d ago</span>` : ""}</td></tr>`).join("")}
      </tbody></table></div>` : emptyState({ title: "No KPIs to track yet.", body: d.note || "" }));
}
function fmtKpi(v, unit) { return unit === "pct" ? pct(v) : unit === "usd" ? usd(v) : n2(v, Math.abs(v) >= 100 ? 0 : 2); }

// ---- FD-3 ----
async function famaFrench(c) {
  const d = await api("/api/fama-french");
  const win = d.window?.from ? `${esc(d.window.from)} to ${esc(d.window.to)}` : "no window";
  c.innerHTML = pageHead(titles["fama-french"], "How much of the fund's return the market, size, value and momentum factors explain, and what is left over as alpha.")
    + sourceLine(d.source, d.asOf, { links: [{ label: "Data library", href: d.sourceUrl }] })
    + (d.ok ? `<section class="panel"><p class="small muted">${esc(d.model)}. Window: ${win} (${d.observations} return periods of about ${d.periodTradingDays} trading days; factors through ${esc(d.window.factorsThrough)}).</p>
      <div class="table-wrap"><table class="data-table"><caption class="sr-only">Factor loadings</caption><thead><tr><th>Factor</th><th class="num">Beta</th><th class="num">t-stat</th></tr></thead><tbody>
        ${d.betas.map((b) => `<tr><td>${esc(b.name)}</td><td class="num">${n2(b.beta)}</td><td class="num">${n2(b.t, 1)}</td></tr>`).join("")}
        <tr><td>Alpha (per year)</td><td class="num">${pct(d.alpha.annualized)}</td><td class="num">${n2(d.alpha.t, 1)}</td></tr>
      </tbody></table></div>
      <p>R-squared: <strong>${n2(d.r2)}</strong> <span class="muted small">(share of the fund's return variation explained by the factors)</span></p>
      <p class="muted small">A short window gives wide error bars: a |t-stat| under 2 means the number is not distinguishable from zero. Alpha here is what the factors do not explain, before judging skill.</p></section>`
      : emptyState({ title: "Not enough data for a factor regression yet.", body: d.reason }));
}

// ---- FD-23 ----
async function trust(c) {
  const d = await api("/api/trust");
  c.innerHTML = pageHead(titles["data-trust"], "Where each key number comes from, when the source says it is from, and whether that is fresh, stale or missing.")
    + `<p class="small">${d.summary.fresh} fresh, ${d.summary.stale} stale, ${d.summary.missing} with no data.</p>`
    + `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Data freshness</caption><thead><tr><th>Number</th><th>Source</th><th>As of</th><th>State</th><th>Note</th></tr></thead><tbody>
      ${d.items.map((i) => `<tr><td>${i.link ? `<a href="${esc(i.link)}">${esc(i.label)}</a>` : esc(i.label)}</td><td>${esc(i.source)}${i.license === "internal" ? ` <span class="badge" title="Licensed for PIF members only">members only</span>` : ""}</td><td>${i.asOf ? esc(fmtAsOf(i.asOf)) : DASH}</td><td>${trustBadge(i, { compact: true })}</td><td class="muted small">${esc(i.detail || "")}</td></tr>`).join("")}</tbody></table></div>
    <p class="muted small">Fresh means newer than that source's own limit (prices and screener data about four days to cover weekends, quarterly 13F about four months, collectors by their schedule). A missing date is never shown as fresh.</p>`;
}
