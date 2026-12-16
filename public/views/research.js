import { daysFromToday } from "../ui/dates.js";
import { differMarker } from "../ui/canonical.js";
import { el, esc, safeUrl, fmtUSD, fmtPct, lowBasisBadge, fmtCompact, fmtNum, fmtRatio, api, can, toast, lockedHint, getPref, setPref, signed, fundContext, invalidateContext, pushRecent, statusBadge, tabNav, icon, skeleton, errorState, bindRetry } from "../shared.js";
import { aiPanelHtml, loadAiPanel } from "../ai.js";
import { destroyAll } from "../charts.js";
import { priceTerminalHtml, mountPriceTerminal } from "../priceTerminal.js";
import { mountMyAlerts } from "../myAlerts.js";
import { mountTripwires } from "./research/tripwires.js";
import { openPopover } from "../ui/popover.js";
import { govContractsPanelHtml, loadGovContracts } from "./govContractsPanel.js";
import { signalsGlanceHtml, loadSignalsGlance } from "./signalsGlance.js";
import { outage, notFound } from "../ui/states.js";
import { term } from "../glossary.js";
import { leadHtml } from "../ui/researchLead.js";

const TABS = [
  ["overview", "Overview"],
  ["financials", "Financials"],
  ["valuation", "Valuation"],
  ["street", "Street"],
  ["risk", "Risk"],
  ["ownership", "Ownership"],
  ["options", "Options"],
  ["filings", "Filings"],
  ["events", "Events"],
  ["thesis", "Thesis"],
  ["notes", "Notes"],
];
// Loaded on demand. Most visits only ever look at Overview, so the other tabs (each with
// its own charts/tables) shouldn't cost anything until a reader actually clicks one.
const TAB_LOADERS = {
  financials: () => import("./research/financials.js"),
  valuation: () => import("./research/valuation.js"),
  street: () => import("./research/street.js"),
  risk: () => import("./research/risk.js"),
  ownership: () => import("./research/ownership.js"),
  options: () => import("./research/options.js"),
  filings: () => import("./research/filings.js"),
  events: () => import("./research/events.js"),
  notes: () => import("./research/notes.js"),
};

export const title = (params) => {
  const tab = TABS.find(([k]) => k === params.tab);
  return `${(params.symbol || "").toUpperCase()}${tab && tab[0] !== "overview" ? ` · ${tab[1]}` : ""}`;
};

// One fetch per ticker; switching tabs reuses it (5-minute freshness).
let cache = null;
async function loadData(symbol, force = false) {
  // Reuse across tab switches for a minute, so the price stays near-live.
  if (!force && cache?.symbol === symbol && Date.now() - cache.at < 60 * 1000) return cache;
  const [data, fund] = await Promise.all([api(`/api/research/${encodeURIComponent(symbol)}`), fundContext()]);
  cache = { symbol, data, fund, at: Date.now() };
  return cache;
}
export function invalidateResearch() { cache = null; }
// Holdings/watchlist changes elsewhere make the cached Owned/Watching state stale.
window.addEventListener("pif:context-changed", () => { cache = null; });

// Yahoo values arrive as { raw } objects, sometimes as strings like "Infinity" or {} when
// missing; only finite numbers get through.
const num = (v) => { const x = v && typeof v === "object" ? v.raw : v; return typeof x === "number" && Number.isFinite(x) ? x : null; };

// One cell of the key-stats strip. href makes the whole cell a link to the tab that explains it.
function ks(label, value, sub = "", href = "") {
  const inner = `<span class="ks-label">${label}</span><span class="ks-value">${value}</span>${sub ? `<span class="ks-sub">${sub}</span>` : ""}`;
  return href ? `<a class="ks" href="${href}">${inner}</a>` : `<div class="ks">${inner}</div>`;
}

function rangeStat(lo, hi, price) {
  if (!lo || !hi) return ks("52-week range", "—");
  const pos = price ? Math.min(100, Math.max(0, ((price - lo) / (hi - lo)) * 100)) : null;
  return ks("52-week range", `<span class="ks-range">${fmtUSD(lo)} to ${fmtUSD(hi)}</span>`,
    pos === null ? "" : `${pos.toFixed(0)}% of range<span class="range-track" aria-hidden="true"><span class="range-dot" style="left:${pos}%"></span></span>`);
}

function chartSummary(points) {
  if (!points?.length) return null;
  const first = points[0], last = points[points.length - 1];
  const closes = points.map((p) => p.close);
  return { first, last, hi: Math.max(...closes), lo: Math.min(...closes), chg: ((last.close - first.close) / first.close) * 100 };
}

export function analystConsensus(trend) {
  const t = trend?.[0];
  if (!t) return null;
  const buy = (t.strongBuy || 0) + (t.buy || 0), hold = t.hold || 0, sell = (t.sell || 0) + (t.strongSell || 0);
  const total = buy + hold + sell;
  if (!total) return null;
  const score = (buy - sell) / total;
  const label = score >= 0.6 ? "Strong buy" : score >= 0.25 ? "Buy" : score > -0.25 ? "Hold" : score > -0.6 ? "Sell" : "Strong sell";
  return { buy, hold, sell, total, label };
}

const isFinancialSector = (data) => /financial/i.test(data.profile?.sector || "");

// ---- Overview tab ----

function renderOverview(c, { symbol, data, fund, price }) {
  const sd = data.stats.summaryDetail || {};
  const keyStats = data.stats.defaultKeyStatistics || {};
  const st = data.street;
  const consensus = analystConsensus(st?.trend);
  const an = data.analysis;
  const lastFy = an?.annual?.at(-1);
  const fin = isFinancialSector(data);
  const profile = data.profile || {};
  const next = st?.nextEarnings?.dates?.[0];
  const daysToEarnings = next ? Math.ceil((new Date(next) - new Date()) / 864e5) : null;

  const base = `#/research/${encodeURIComponent(symbol)}`;
  // One value per metric, picked on the server; a marker lists the other sources when they disagree.
  const cn = data.canonical || {};
  const cv = (m, fallback) => (cn[m] && cn[m].value != null ? cn[m].value : fallback);
  const dm = (m, f) => differMarker(cn[m], f);
  const peV = cv("pe", num(sd.trailingPE)), fwdV = cv("forwardPe", num(keyStats.forwardPE)), betaV = cv("beta", st?.keyStats?.beta ?? null);
  const targetV = cv("target", st?.targets?.mean ?? null);
  const upsideV = targetV && price ? targetV / price - 1 : st?.targets?.upside ?? null;
  const nextEarn = cn.earningsDate?.value || next;
  const daysToNext = nextEarn ? daysFromToday(nextEarn) : null;

  c.innerHTML = `
    <div class="research-top">${priceTerminalHtml(symbol)}</div>

    ${leadHtml({ summary: profile.longBusinessSummary, position: (fund?.positions || []).find((p) => p.symbol === symbol) || null, thesis: data.thesis, onWatchlist: !!fund?.watched?.has(symbol), ageDays: data.thesis?.updatedAt ? Math.max(0, Math.floor((Date.now() - Date.parse(`${String(data.thesis.updatedAt).replace(" ", "T")}${/Z|[+-]\d\d:?\d\d$/.test(String(data.thesis.updatedAt)) ? "" : "Z"}`)) / 864e5)) : null, base })}
    <section class="keystats" aria-label="Key statistics">
      ${ks("Market cap", fmtCompact(num(sd.marketCap)))}
      ${ks(term("peRatio", "P/E"), `${peV != null ? peV.toFixed(1) : "—"}${dm("pe", (v) => v.toFixed(1))}`, fwdV ? `Forward ${fwdV.toFixed(1)}${dm("forwardPe", (v) => v.toFixed(1))}` : "", `${base}/valuation`)}
      ${rangeStat(num(sd.fiftyTwoWeekLow), num(sd.fiftyTwoWeekHigh), price)}
      ${ks("Dividend yield", cv("dividendYield", num(sd.dividendYield)) ? `${(cv("dividendYield", num(sd.dividendYield)) * 100).toFixed(2)}%` : "—", `${st?.exDividendDate ? `Ex-div ${esc(st.exDividendDate)}` : ""}${dm("dividendYield", (v) => `${(v * 100).toFixed(2)}%`)}`)}
      ${ks("Analyst consensus", consensus ? consensus.label : "—",
        consensus ? `${consensus.buy} buy · ${consensus.hold} hold · ${consensus.sell} sell<span class="consensus-bar" aria-hidden="true"><span style="flex:${consensus.buy}" class="c-buy"></span><span style="flex:${consensus.hold}" class="c-hold"></span><span style="flex:${consensus.sell}" class="c-sell"></span></span>` : "", `${base}/street`)}
      ${ks("Upside to target", upsideV != null ? signed(upsideV * 100, fmtPct(upsideV * 100), { neutral: true }) : "—", targetV ? `Mean ${fmtUSD(targetV)}${dm("target", fmtUSD)}${st?.targets?.analysts ? ` · ${st.targets.analysts} analysts` : ""}` : "", `${base}/street`)}
      ${ks("Next earnings", nextEarn ? esc(nextEarn) : "—", daysToNext !== null ? `${daysToNext >= 0 ? `in ${daysToNext} days` : "date passed"}${st?.nextEarnings?.estimated ? " (estimated)" : ""}${dm("earningsDate", esc)}` : "", `${base}/street`)}
      ${fin
        ? ks("ROE (last FY)", fmtRatio(lastFy?.roe), "Key return metric for financials", `${base}/financials`)
        : ks(term("roic", "ROIC (last FY)"), fmtRatio(lastFy?.roic), lastFy ? `FCF margin ${fmtRatio(lastFy.fcfMargin)}` : "", `${base}/financials`)}
      ${ks("Piotroski F-score", an?.piotroski && !fin ? `${an.piotroski.score}/${an.piotroski.outOf}` : "—", an?.piotroski && !fin ? an.piotroski.verdict : fin ? "Not meaningful for financials" : "", `${base}/financials`)}
      ${ks(term("beta", "Beta"), betaV != null ? betaV.toFixed(2) : "—", `vs the market${dm("beta", (v) => v.toFixed(2))}`, `${base}/risk`)}
    </section>
    ${signalsGlanceHtml()}

    <div class="research-layout">
      <div class="research-main">
        ${data.position ? renderPosition(data.position, price) : ""}

        <section class="panel" aria-labelledby="news-h">
          <div class="panel-head"><h3 id="news-h">News</h3><div id="newsTriageActions"></div></div>
          <div id="newsBody">${renderNews(data.news, !!data.errors?.news)}</div>
        </section>
        <details class="panel exec-panel">
          <summary><strong id="exec-h">Placing a trade? Execution helper</strong> <span class="muted small">bid/ask, spread, suggested limit</span></summary>
          <div class="form-row">
            <label class="field-inline">Direction
              <select id="execDir"><option value="buy">Buy</option><option value="sell">Sell</option></select>
            </label>
            <label class="field-inline">Order size (shares) <input id="execShares" type="number" min="0" step="1" inputmode="numeric" placeholder="e.g. 100" /></label>
          </div>
          <div id="execBody" class="small">${skeleton("text", { rows: 3, label: "Loading live bid/ask" })}</div>
        </details>
      </div>
      <aside class="research-side" aria-label="Company context">
        ${aiPanelHtml({ id: "aiResearch", title: "AI research", symbol })}
        <section class="panel" aria-labelledby="about-h">
          <h3 id="about-h">About</h3>
          ${profile.longBusinessSummary ? `
            <details class="about">
              <summary>${esc(profile.longBusinessSummary.slice(0, 280))}${profile.longBusinessSummary.length > 280 ? "… <span class=\"btn-link\">Read more</span>" : ""}</summary>
              <p class="small">${esc(profile.longBusinessSummary.slice(280))}</p>
            </details>` : `<p class="muted">No company profile available.</p>`}
          <dl class="facts small">
            ${profile.fullTimeEmployees ? `<dt>Employees</dt><dd>${fmtNum(profile.fullTimeEmployees)}</dd>` : ""}
            ${profile.city ? `<dt>HQ</dt><dd>${esc([profile.city, profile.state, profile.country].filter(Boolean).join(", "))}</dd>` : ""}
          </dl>
          ${profile.website ? `<p class="small"><a href="${safeUrl(profile.website)}" target="_blank" rel="noopener">Company website<span class="sr-only"> (opens in new tab)</span></a></p>` : ""}
        </section>
        <section class="panel" aria-labelledby="peers-h">
          <h3 id="peers-h">Peers &amp; competitors</h3>
          ${renderPeers(data.peers, fund, symbol)}
        </section>
        <section class="panel" aria-labelledby="supply-h">
          <h3 id="supply-h">Supply chain</h3>
          <div id="supplyBody">${skeleton("text", { rows: 3, label: "Checking the latest 10-K for major customers" })}</div>
        </section>
        ${govContractsPanelHtml()}
        <section class="panel" aria-labelledby="factor-h">
          <div class="panel-head"><h3 id="factor-h">Factor profile</h3><a class="small" href="#/factors">Fund scorecard →</a></div>
          <div id="factorBody">${skeleton("cards", { rows: 3, label: "Scoring factors" })}</div>
        </section>
        <section class="panel" aria-labelledby="erx-h">
          <div class="panel-head"><h3 id="erx-h">Earnings reactions</h3><a class="small" href="#/earnings-week">Earnings week →</a></div>
          <div id="erxBody">${skeleton("text", { rows: 3, label: "Loading earnings reaction history" })}</div>
        </section>
      </aside>
    </div>`;

  loadEarningsReactions(symbol);
  loadAiPanel("aiResearch", { symbol });
  mountPriceTerminal({ symbol, position: data.position, thesis: data.thesis, priceAlerts: data.priceAlerts, trades: data.trades, peers: data.peers });
  loadFactorProfile(symbol);
  loadGovContracts(symbol);
  loadSignalsGlance(symbol, data);
  loadExecution(symbol);
  loadNewsTriage(symbol, data.news, !!data.errors?.news);
  loadSupplyChain(symbol);
  el("execDir")?.addEventListener("change", () => loadExecution(symbol));
  el("execShares")?.addEventListener("input", () => loadExecution(symbol));
}

// FD-17: price move after past earnings (1 and 5 days, against SPY). Says so when no Finnhub key is set.
async function loadEarningsReactions(symbol) {
  const box = el("erxBody");
  if (!box) return;
  try {
    const { reactionTable } = await import("./earningsWeek.js");
    const r = await api(`/api/research/${encodeURIComponent(symbol)}/earnings-history`);
    if (el("erxBody")) el("erxBody").innerHTML = reactionTable(r);
  } catch (err) {
    if (el("erxBody")) el("erxBody").innerHTML = `<p class="muted small">Couldn't load earnings reactions: ${esc(err.message)}</p>`;
  }
}

let execTimer = null;
async function loadExecution(symbol) {
  clearTimeout(execTimer);
  execTimer = setTimeout(async () => {
    const box = el("execBody");
    if (!box) return;
    const dir = el("execDir")?.value || "buy";
    const shares = el("execShares")?.value;
    let r;
    try {
      r = await api(`/api/execution/${encodeURIComponent(symbol)}?direction=${dir}${shares ? `&shares=${encodeURIComponent(shares)}` : ""}`);
    } catch (err) {
      if (el("execBody")) {
        box.innerHTML = errorState({ title: "Couldn't load execution data.", detail: err.message, retryId: "load" });
        bindRetry(box, "load", () => loadExecution(symbol));
      }
      return;
    }
    if (!el("execBody")) return;
    if (r.error || r.mid === null) { box.innerHTML = `<p class="muted">${esc(r.error || "No bid/ask quote available for this ticker.")}</p>`; return; }
    box.innerHTML = `
      <dl class="facts">
        <dt>Bid / Ask</dt><dd>${fmtUSD(r.bid)} / ${fmtUSD(r.ask)}</dd>
        <dt>Spread</dt><dd>${r.spreadPct != null ? fmtRatio(r.spreadPct, 2) : "—"}</dd>
        <dt>Avg daily volume</dt><dd>${r.avgDailyVolume ? fmtNum(r.avgDailyVolume) : "—"}</dd>
        ${r.participationPct != null ? `<dt>Order vs avg volume</dt><dd>${fmtRatio(r.participationPct, 2)}</dd>` : ""}
        ${r.estimatedCostBps != null ? `<dt>Est. cost</dt><dd>~${r.estimatedCostBps.toFixed(0)} bps</dd>` : ""}
        ${r.suggestedLimitPrice != null ? `<dt>Suggested limit</dt><dd>${fmtUSD(r.suggestedLimitPrice)}</dd>` : ""}
      </dl>
      ${r.warnings?.length ? `<ul class="link-list small">${r.warnings.map((w) => `<li class="tone-bad">${esc(w)}</li>`).join("")}</ul>` : `<p class="muted small">No execution warnings right now.</p>`}
      <p class="muted small">A rough estimate from the current bid/ask and 3-month average volume: not a guaranteed fill price.</p>`;
  }, 300);
}

async function loadSupplyChain(symbol) {
  const box = el("supplyBody");
  if (!box) return;
  let r;
  try {
    r = await api(`/api/research/${encodeURIComponent(symbol)}/supply-chain`);
  } catch (err) {
    if (el("supplyBody")) {
      box.innerHTML = errorState({ title: "Couldn't check the supply chain.", detail: err.message, retryId: "load" });
      bindRetry(box, "load", () => { box.innerHTML = skeleton("text", { rows: 3, label: "Trying again" }); loadSupplyChain(symbol); });
    }
    return;
  }
  if (!el("supplyBody")) return;
  if (!r.customers?.length) { box.innerHTML = `<p class="muted small">No major-customer disclosure (≥10% of revenue) found in the latest 10-K.</p>`; return; }
  box.innerHTML = `
    <ul class="link-list small">${r.customers.map((c) => `
      <li>${c.ticker ? `<a class="symbol-cell" href="#/research/${encodeURIComponent(c.ticker)}">${esc(c.ticker)}</a>` : esc(c.customer)}: ${c.pct}% of revenue
        ${c.gap != null ? `<div class="muted">Customer's 3-month return ${signed(c.customerReturn * 100, fmtPct(c.customerReturn * 100))} vs ${esc(symbol)}'s ${signed(c.supplierReturn * 100, fmtPct(c.supplierReturn * 100))}</div>` : ""}</li>`).join("")}</ul>
    <p class="muted small">From the ${esc(r.filing?.filingDate || "")} 10-K. A big customer's recent return can lead a supplier's (Cohen &amp; Frazzini, 2008). Not a signal by itself.</p>`;
}

const FACTOR_LABEL = [["value", "Value"], ["momentum", "Momentum"], ["quality", "Quality"], ["lowVol", "Low volatility"], ["size", "Size"]];
async function loadFactorProfile(symbol) {
  const box = el("factorBody");
  if (!box) return;
  let f;
  try {
    f = await api(`/api/factors/${encodeURIComponent(symbol)}`);
  } catch (err) {
    if (el("factorBody")) {
      box.innerHTML = errorState({ title: "Couldn't score factors.", detail: err.message, retryId: "load" });
      bindRetry(box, "load", () => { box.innerHTML = skeleton("text", { rows: 3, label: "Trying again" }); loadFactorProfile(symbol); });
    }
    return;
  }
  if (!el("factorBody")) return;
  if (f.error) { box.innerHTML = `<p class="muted">No factor data available.</p>`; return; }
  box.innerHTML = `
    <dl class="facts">${FACTOR_LABEL.map(([k, label]) => `<dt>${label}</dt><dd>${Number.isFinite(f[k]) ? `${Math.round(f[k])}<span class="small muted">/100</span>` : "—"}</dd>`).join("")}</dl>
    <p class="muted small">Percentile vs the fund's holdings + watchlist (100 = best in the group, 50 = neutral).</p>`;
}

function renderPosition(p, price) {
  const mv = price ? p.shares * price : p.marketValue;
  const gain = mv - p.totalCost;
  const gainPct = p.totalCost ? (gain / p.totalCost) * 100 : null;
  return `
    <section class="panel position-panel" aria-labelledby="pos-h">
      <h3 id="pos-h">The fund's position</h3>
      <div class="kv-grid kv-4">
        <div><span class="muted small">Shares</span><strong>${p.shares.toLocaleString()}</strong></div>
        <div><span class="muted small">Avg cost</span><strong>${fmtUSD(p.avgCost)}</strong></div>
        <div><span class="muted small">Value${price ? " (live)" : ""}</span><strong>${fmtUSD(mv)}</strong></div>
        <div><span class="muted small">Gain</span><strong>${signed(gain, fmtUSD(gain))}${gainPct !== null ? ` <span class="small">(${fmtPct(gainPct)})</span>${lowBasisBadge(gainPct)}` : ""}</strong></div>
      </div>
      ${p.notes ? `<p class="muted small">Note: ${esc(p.notes)}</p>` : ""}
    </section>`;
}

const TRIAGE_TONE = { positive: "tone-good", negative: "tone-bad", neutral: "" };
function renderNews(news, errored, triageBySymbolUrl = {}) {
  if (!news || !news.length) {
    return `<p class="muted">${errored ? "News is unavailable right now (needs a Finnhub API key on the server)." : "No news in the last two weeks."}</p>`;
  }
  return `<ul class="news-list">${news.slice(0, 8).map((n) => {
    const t = triageBySymbolUrl[n.url];
    return `
    <li>
      <a href="${safeUrl(n.url)}" target="_blank" rel="noopener">${esc(n.headline)}<span class="sr-only"> (opens in new tab)</span></a>
      ${t?.materiality != null ? `<span class="badge ${t.materiality >= 7 ? "badge-danger" : t.materiality >= 4 ? "badge-warn" : ""}" title="${esc(t.reason || "")}">Materiality ${t.materiality}/10 <span class="${TRIAGE_TONE[t.direction] || ""}">${esc(t.direction || "")}</span></span>` : ""}
      <div class="muted small">${esc(n.source || "")}${n.datetime ? ` · ${new Date(n.datetime).toLocaleDateString()}` : ""}${t?.reason ? `: ${esc(t.reason)}` : ""}</div>
    </li>`;
  }).join("")}</ul>`;
}

async function loadNewsTriage(symbol, newsList, errored) {
  const actions = el("newsTriageActions");
  if (!actions) return;
  let r;
  try { r = await api(`/api/research/${encodeURIComponent(symbol)}/news-triage`); } catch { return; }
  if (!el("newsTriageActions")) return;
  const byUrl = Object.fromEntries((r.items || []).map((n) => [n.url, n]));
  const body = el("newsBody");
  if (body) body.innerHTML = renderNews(newsList, errored, byUrl);
  if (r.aiEnabled === false) {
    actions.innerHTML = `<span class="muted small">AI news scoring: coming soon</span>`;
  } else if (can("ai") && r.aiEnabled) {
    actions.innerHTML = `<button type="button" class="btn btn-ghost btn-sm" id="triageBtn">Score with AI</button>`;
    el("triageBtn").addEventListener("click", async (e) => {
      e.target.disabled = true;
      e.target.textContent = "Scoring…";
      try {
        const res = await api(`/api/research/${encodeURIComponent(symbol)}/news-triage`, { method: "POST" });
        const byUrl2 = Object.fromEntries((res.items || []).map((n) => [n.url, n]));
        if (el("newsBody")) el("newsBody").innerHTML = renderNews(newsList, errored, byUrl2);
        actions.innerHTML = "";
      } catch (err) {
        toast(err.message, { type: "error" });
        e.target.disabled = false;
        e.target.textContent = "Score with AI";
      }
    });
  }
}

function renderPeers(peers, fund, symbol) {
  if (!peers || !peers.length) return `<p class="muted">No peer data available.</p>`;
  return `<div class="chip-list">${peers.map((p) => `
    <a class="chip" href="#/research/${encodeURIComponent(p)}">${esc(p)}${statusBadge(p, fund)}</a>`).join("")}</div>
    <p class="muted small"><a href="#/research/${encodeURIComponent(symbol)}/valuation">Compare valuations side by side →</a></p>`;
}

// ---- Thesis tab: team thesis + target, price alerts, pitches ----

let dirty = false;
function onBeforeUnload(e) {
  if (dirty) { e.preventDefault(); e.returnValue = ""; }
}

const thesisMeta = (t) =>
  t?.updatedAt ? `Last edited${t.author ? ` by <strong>${esc(t.author)}</strong>` : ""} on ${esc(t.updatedAt.slice(0, 10))}` : "No thesis written yet.";

function renderThesisTab(c, { symbol, data, price, unlocked }) {
  const t = data.thesis;
  let author = "";
  try { author = localStorage.getItem("pif_author") || ""; } catch { /* ignore */ }
  const sinceThesis = t?.priceAtThesis && price ? price / t.priceAtThesis - 1 : null;
  const toTarget = t?.targetPrice && price ? t.targetPrice / price - 1 : null;

  c.innerHTML = `
    <div class="research-layout">
      <div class="research-main">
        <section class="panel" aria-labelledby="thesis-h">
          <div class="panel-head"><h3 id="thesis-h">Team thesis</h3><span class="muted small" id="thesisMeta">${thesisMeta(t)}</span></div>
          ${t?.thesisStatus ? `<p class="small"><span class="badge ${{ intact: "badge-owned", watch: "badge-watch", weakened: "badge-warn", broken: "badge-danger" }[t.thesisStatus] || ""}">Thesis ${esc(t.thesisStatus)}</span> ${esc(t.thesisStatusNote || "")} <span class="muted">Approved by ${esc(t.thesisStatusBy || "a member")} on ${esc((t.thesisStatusAt || "").slice(0, 10))} from an agent's thesis check.</span></p>` : ""}
          ${t?.targetPrice ? `
            <div class="kv-grid kv-4 thesis-kpis">
              <div><span class="muted small">Team target</span><strong>${fmtUSD(t.targetPrice)}</strong></div>
              <div><span class="muted small">Upside from here</span><strong>${toTarget !== null ? signed(toTarget * 100, fmtPct(toTarget * 100)) : "—"}</strong></div>
              <div><span class="muted small">Price when set</span><strong>${t.priceAtThesis ? fmtUSD(t.priceAtThesis) : "—"}</strong></div>
              <div><span class="muted small">Move since</span><strong>${sinceThesis !== null ? signed(sinceThesis * 100, fmtPct(sinceThesis * 100)) : "—"}</strong></div>
            </div>` : ""}
          ${unlocked ? `
            <label for="thesisInput" class="field-label">Thesis</label>
            <textarea id="thesisInput" rows="10" placeholder="Why own it? Key risks, catalysts, valuation, and what would make us sell…"></textarea>
            <div class="thesis-actions">
              <label class="inline-label">Target price ($) <input id="thesisTarget" type="number" step="any" min="0" inputmode="decimal" value="${t?.targetPrice ?? ""}" /></label>
              <label class="inline-label">Your name <input id="thesisAuthor" value="${esc(author)}" autocomplete="name" /></label>
              <button id="saveThesisBtn" class="btn btn-primary">Save thesis</button>
              <span id="thesisStatus" class="muted small" role="status"></span>
            </div>
            <p class="muted small">Setting a target locks in today's price so the call can be graded later. Price alerts and the Portfolio alerts feed flag when it's reached.</p>` : `
            <div id="thesisRead" class="thesis-read">${t?.thesis ? "" : `<p class="muted">No thesis yet.</p>`}</div>
            ${lockedHint("Sign in to write or edit the thesis.")}`}
        </section>
        ${unlocked ? `<div id="thesisTimelineBox"></div>` : ""}
      </div>
      <aside class="research-side">
        <section class="panel" aria-labelledby="pitch-h">
          <h3 id="pitch-h">Pitches</h3>
          ${data.pitches.length ? `<ul class="link-list">${data.pitches.map((p) => `
            <li><a href="#/pitches/${p.id}">${esc(p.direction.toUpperCase())} ${esc(symbol)}</a>
              <span class="status-pill status-${esc(p.status)}">${esc(p.status)}</span>
              <div class="muted small">${esc(p.author)} · ${esc(p.createdAt.slice(0, 10))}${p.basePrice ? ` · base ${fmtUSD(p.basePrice)}` : ""}</div></li>`).join("")}</ul>`
            : `<p class="muted">No pitches yet.</p>`}
          ${can("member") ? `<p><a class="btn btn-ghost btn-sm" href="#/pitches/new/${encodeURIComponent(symbol)}?from=thesis">Start a pitch from this thesis</a></p>` : ""}
        </section>
        <section class="panel" aria-labelledby="tw-h">
          <h3 id="tw-h">Exit tripwires</h3>
          <p class="muted small">Conditions that mean "revisit or sell", written down in advance. Nothing is sent until one trips.</p>
          <div id="tripwireBox"></div>
        </section>
        <section class="panel" aria-labelledby="alerts-h">
          <h3 id="alerts-h">Price alerts</h3>
          ${unlocked ? `<p class="pf-sub">Just for me</p><div id="myAlertsBox"></div><p class="pf-sub">For the club <span class="muted small">(everyone sees these on the Alerts page)</span></p>` : ""}
          <ul class="link-list" id="alertList">
            ${data.priceAlerts.map((a) => `<li>${a.direction === "above" ? "Rises above" : "Falls below"} <strong>${fmtUSD(a.price)}</strong>${a.note ? ` <span class="muted small">(${esc(a.note)})</span>` : ""}
              ${unlocked ? `<button class="btn-link small" data-del-alert="${a.id}" aria-label="Delete alert at ${fmtUSD(a.price)}">Remove</button>` : ""}</li>`).join("") || `<li class="muted">No alerts set.</li>`}
          </ul>
          ${unlocked ? `
            <form id="alertForm" class="alert-form">
              <label class="sr-only" for="alertDir">Direction</label>
              <select id="alertDir"><option value="above">Above</option><option value="below">Below</option></select>
              <label class="sr-only" for="alertPrice">Price</label>
              <input id="alertPrice" type="number" step="any" min="0" placeholder="Price" required inputmode="decimal" />
              <button class="btn btn-ghost btn-sm">Add alert</button>
            </form>` : lockedHint("Sign in to set alerts.")}
        </section>
      </aside>
    </div>`;

  mountTripwires(el("tripwireBox"), { symbol });
  if (unlocked) import("./research/thesisTimeline.js").then((m) => m.mountThesisTimeline(el("thesisTimelineBox"), { symbol })).catch((e) => console.warn("[thesis] timeline failed", e)); // WS4
  if (unlocked) {
    let draft = null;
    try { draft = localStorage.getItem(`pif_draft_${symbol}`); } catch { /* ignore */ }
    el("thesisInput").value = draft ?? (t?.thesis || "");
    if (draft !== null && draft !== (t?.thesis || "")) {
      dirty = true;
      el("thesisStatus").textContent = "Restored your unsaved draft";
    }
    el("thesisInput").addEventListener("input", (e) => {
      dirty = true;
      el("thesisStatus").textContent = "Unsaved changes";
      try { localStorage.setItem(`pif_draft_${symbol}`, e.target.value); } catch { /* ignore */ }
    });
    el("saveThesisBtn").addEventListener("click", () => saveThesis(symbol, price));
    mountMyAlerts(el("myAlertsBox"), { symbol });
    const qs = new URLSearchParams(location.hash.split("?")[1] || "");
    if (qs.get("alert") || qs.get("price")) { // from "Alert" in the header, row menu or palette
      if (qs.get("price")) el("alertPrice") && (el("alertPrice").value = qs.get("price"));
      el("alertPrice")?.scrollIntoView({ block: "center" }); el("alertPrice")?.focus({ preventScroll: true });
    }
    window.addEventListener("beforeunload", onBeforeUnload);

    el("alertForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api("/api/price-alerts", { method: "POST", body: JSON.stringify({ symbol, direction: el("alertDir").value, price: Number(el("alertPrice").value) }) });
        toast("Alert added.", { type: "success" });
        rerender(true);
      } catch (err) { toast(err.message, { type: "error" }); }
    });
    c.querySelectorAll("[data-del-alert]").forEach((b) => b.addEventListener("click", async () => {
      try {
        await api(`/api/price-alerts/${b.dataset.delAlert}`, { method: "DELETE" });
        rerender(true);
      } catch (err) { toast(err.message, { type: "error" }); }
    }));
  } else if (t?.thesis) {
    el("thesisRead").textContent = t.thesis;
  }
}

async function saveThesis(symbol, price) {
  const author = el("thesisAuthor").value.trim();
  if (!author) {
    el("thesisAuthor").setAttribute("aria-invalid", "true");
    el("thesisStatus").textContent = "Add your name so the team knows who wrote this.";
    el("thesisAuthor").focus();
    return;
  }
  el("thesisAuthor").removeAttribute("aria-invalid");
  try { localStorage.setItem("pif_author", author); } catch { /* ignore */ }
  const btn = el("saveThesisBtn");
  btn.disabled = true;
  try {
    await api(`/api/research/${encodeURIComponent(symbol)}/thesis`, {
      method: "PUT",
      body: JSON.stringify({ author, thesis: el("thesisInput").value, targetPrice: el("thesisTarget").value, priceAtThesis: price }),
    });
    dirty = false;
    try { localStorage.removeItem(`pif_draft_${symbol}`); } catch { /* ignore */ }
    toast(`Thesis for ${symbol} saved.`, { type: "success" });
    rerender(true);
  } catch (err) {
    el("thesisStatus").textContent = `Not saved: ${err.message}`;
  } finally {
    btn.disabled = false;
  }
}

function rerender(force) {
  if (force) cache = null;
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

// ---- Page shell ----

export async function mount(container, params, opts = {}) {
  const symbol = (params.symbol || "").toUpperCase();
  let tab = TABS.some(([k]) => k === params.tab) ? params.tab : "overview";
  // R1: a bare #/research/X reopens the tab this member used last; opening a tab remembers it.
  const rememberable = (k) => TABS.some(([t]) => t === k) && k !== "options";
  if (!params.tab) {
    const last = getPref("researchTab", "overview");
    if (last !== "overview" && rememberable(last)) { tab = last; history.replaceState(null, "", `#/research/${encodeURIComponent(symbol)}/${last}${location.hash.includes("?") ? location.hash.slice(location.hash.indexOf("?")) : ""}`); }
  } else if (rememberable(tab) && getPref("researchTab", "overview") !== tab) setPref("researchTab", tab);
  window.removeEventListener("beforeunload", onBeforeUnload);
  dirty = false;
  destroyAll();

  if (!cache || cache.symbol !== symbol) container.innerHTML = skeleton("cards", { label: `Loading research on ${symbol}` });
  let ctx;
  try {
    ctx = await loadData(symbol);
  } catch (err) {
    container.innerHTML = `<div class="page-head"><h2>${esc(symbol)}</h2></div>${errorState({ title: `Couldn't load research on ${symbol}.`, detail: err.message, retryId: "page" })}`;
    bindRetry(container, "page", () => mount(container, params, opts));
    return;
  }
  const { data, fund } = ctx;

  if (data.notFound) {
    // Every source failed -> outage (retry), not "unknown ticker". Only a clean empty answer means unknown.
    const failed = data.errors?.chart && data.errors?.quoteSummary;
    container.innerHTML = failed
      ? `<div class="page-head"><h2>${esc(symbol)}</h2></div><div class="page-pad">${outage("The market-data source", { retryId: "page", detail: `Nothing could be loaded for ${symbol} because the data source is unreachable. This does not mean the ticker is wrong.` })}</div>`
      : `<div class="page-head"><h2>No results for “${esc(symbol)}”</h2></div>
      <div class="page-pad">${notFound(`We couldn't find price or company data for ${symbol}.`, { href: "#/research", label: "Back to Research" })}
        <p class="muted">Search by company name in the box at the top. Share classes use a dash (BRK-B). ETFs and funds have price data but no SEC fundamentals.</p>
      </div>`;
    if (failed) bindRetry(container, "page", () => { cache = null; mount(container, params, opts); });
    return;
  }

  pushRecent(symbol);
  const profile = data.profile || {};
  const price = data.technicals?.price ?? null;
  const unlocked = can("member");
  const cs = chartSummary(data.chart);
  const owned = !!data.position, watched = !!data.watch;
  const base = `#/research/${encodeURIComponent(symbol)}`;

  // Status pills sit beside the name; everything secondary lives in the "More" menu.
  const rf = data.redFlags;
  const pills = [];
  if (rf && rf.level !== "clean") pills.push(`<a class="badge ${rf.level === "concern" ? "badge-danger" : "badge-warn"}" href="${base}/filings">${icon("flag", { size: 12 })} ${esc(rf.label)}</a>`);
  if (owned) pills.push(`<span class="badge badge-owned">Owned</span>`);
  else if (watched) pills.push(`<span class="badge badge-watch">Watching</span>`);
  let hasDraft = false;
  try { hasDraft = !!(localStorage.getItem(`pif_draft_${symbol}`) || "").trim(); } catch { /* ignore */ }
  if (hasDraft) pills.push(`<a class="badge badge-warn" href="${base}/thesis" title="You started a thesis here and never saved it">Unsaved draft</a>`);

  const PARTIAL_LABELS = { chart: "price chart", quote: "live quote", quoteSummary: "company profile and estimates", peers: "peer comparison", financials: "financial statements", news: "news", sec: "SEC filings", filings: "SEC filings" };
  const partial = Object.entries(data.errors || {}).filter(([, v]) => v).map(([k]) => PARTIAL_LABELS[k] || k);

  container.innerHTML = `
    <div class="page-head research-head research-head-sticky">
      <div>
        <h2>${esc(symbol)}${data.name ? ` <span class="company-name">${esc(data.name)}</span>` : ""}<span class="head-pills" id="headPills">${pills.join("")}</span></h2>
        <p class="muted page-desc">${[profile.sector, profile.industry].filter(Boolean).map(esc).join(" · ") || "&nbsp;"}</p>
      </div>
      <div class="research-price">
        ${price !== null ? `<div class="price-tag">${fmtUSD(price)}</div>` : `<div class="muted small">Price unavailable</div>`}
        <div class="small">
          ${data.quote?.changePct != null ? `${signed(data.quote.changePct, fmtPct(data.quote.changePct))} <span class="muted">${["REGULAR", "POST"].includes(data.quote.marketState) ? "today" : "last session"}</span>` : ""}
          ${cs ? `${data.quote?.changePct != null ? " · " : ""}${signed(cs.chg, fmtPct(cs.chg))} <span class="muted">1Y</span>` : ""}
        </div>
        ${data.quote?.time ? `<div class="muted small price-time">${{ REGULAR: "Live", PRE: "Pre-market", POST: "After hours" }[data.quote.marketState] || "At close"} · ${esc(new Date(data.quote.time).toLocaleString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", month: "short", day: "numeric" }))} ET</div>` : ""}
      </div>
      <div class="page-actions">
        ${can("ai") ? `<button type="button" class="btn btn-ghost ask-open" data-ask-open title="Ask PIF about ${esc(symbol)} (press A)"><span>Ask about ${esc(symbol)}</span></button>` : ""}
        ${can("ai") ? `<a class="btn btn-ghost" href="#/why-cheap/${encodeURIComponent(symbol)}">Why is it cheap?</a>` : ""}
        ${unlocked ? `<button id="followBtn" type="button" class="btn btn-ghost" aria-pressed="${getPref("myTickers", []).includes(symbol)}">${icon(getPref("myTickers", []).includes(symbol) ? "star-filled" : "star", { size: 16 })}<span>${getPref("myTickers", []).includes(symbol) ? "Following" : "Follow"}</span></button>
        <button id="listsBtn" type="button" class="btn btn-ghost" aria-haspopup="dialog">${icon("briefcase", { size: 16 })}<span>Lists</span></button>` : ""}
        <a class="btn btn-ghost" id="alertLink" href="${base}/thesis?alert=1">${icon("bell", { size: 16 })}<span>Alert</span></a>
        <button type="button" class="btn btn-ghost" id="compareWith" aria-haspopup="dialog" title="Compare ${esc(symbol)} with another ticker">${icon("eye", { size: 16 })}<span>Compare with…</span></button>
        ${can("trade") ? `<a class="btn btn-ghost" href="#/transactions?symbol=${encodeURIComponent(symbol)}">${icon("plus", { size: 16 })}<span>Record trade</span></a>` : ""}
        <a class="btn btn-primary" href="#/pitches/new/${encodeURIComponent(symbol)}">Start a pitch</a>
        <button id="moreBtn" type="button" class="btn btn-ghost" aria-haspopup="dialog" aria-expanded="false" aria-label="More actions">${icon("more-horizontal", { size: 18 })}<span class="more-label">More</span></button>
      </div>
    </div>
    ${partial.length ? `<p class="notice" role="note">Some data couldn't be loaded because the data source was unreachable (${partial.map(esc).join(", ")}). Fund data on this page is unaffected.</p>` : ""}
    ${tab === "overview" && unlocked ? `<div id="trustStrip"></div><div id="universeCard"></div><div id="peerStrip"></div>` : ""}
    <div class="rdoc">
      <nav class="rdoc-outline" aria-label="${esc(symbol)} research sections">
        ${TABS.map(([k, label]) => `<a class="rdoc-link" data-sec="${k}" href="${k === "overview" ? base : `${base}/${k}`}"${k === tab ? ' aria-current="true"' : ""}>${label}</a>`).join("")}
      </nav>
      <div class="rdoc-body" id="tabBody"></div>
    </div>`;

  if (tab === "overview" && unlocked) {
    import("../ui/trust.js").then((m) => m.mountTrustStrip(el("trustStrip"), api, ["prices", "screener", "insiders", "congress", "thirteenf"])).catch(() => {});
    import("./research/peerStrip.js").then((m) => m.mountPeerStrip(el("peerStrip"), symbol)).catch(() => {});
  }
  if (tab === "overview" && unlocked) import("./research/universeCard.js").then((m) => m.mountUniverseCard(el("universeCard"), symbol)).catch(() => {});
  const body = el("tabBody");
  const tctx = { symbol, data, fund, price, unlocked, isFinancial: isFinancialSector(data) };
  // Options is a deep table, so it keeps a page of its own. Everything else is one document:
  // Overview renders now, and each later section renders when it scrolls near the screen.
  if (tab === "options") {
    body.innerHTML = skeleton("rows", { label: "Loading options" });
    const mod = await TAB_LOADERS.options();
    if (el("tabBody") !== body) return;
    await mod.render(body, tctx);
  } else {
    mountDocument(body, tctx, tab, base);
  }
  el("followBtn")?.addEventListener("click", async () => {
    const list = getPref("myTickers", []);
    const on = !list.includes(symbol);
    await setPref("myTickers", on ? [...list, symbol] : list.filter((x) => x !== symbol));
    el("followBtn").setAttribute("aria-pressed", String(on));
    el("followBtn").innerHTML = `${icon(on ? "star-filled" : "star", { size: 16 })}<span>${on ? "Following" : "Follow"}</span>`;
    toast(on ? `Following ${symbol}. It'll show in "For you" on Today.` : `Stopped following ${symbol}.`);
  });
  el("listsBtn")?.addEventListener("click", async (e) => { const { openListMenu } = await import("../listMenu.js"); openListMenu(e.currentTarget, symbol); });
  el("compareWith")?.addEventListener("click", async (e) => {
    const { openPopover } = await import("../ui/popover.js");
    const box = document.createElement("form");
    box.innerHTML = `<label class="small">Compare ${esc(symbol)} with <input name="t" data-ticker maxlength="10" autocomplete="off" placeholder="Ticker" required /></label> <button class="btn btn-sm" type="submit">Compare</button>`;
    box.addEventListener("submit", (ev) => { ev.preventDefault(); const t = box.t.value.trim().toUpperCase(); if (t) location.hash = `#/compare/${encodeURIComponent(symbol)},${encodeURIComponent(t)}`; });
    openPopover({ anchor: e.currentTarget, content: box, label: "Compare with another ticker", placement: "bottom-end", width: 280 });
    box.t.focus();
  });
  el("moreBtn").addEventListener("click", (e) => openMoreMenu(e.currentTarget, { symbol, price, owned, watched, unlocked }));
}

// ---- Research as one document (revamp 2B) ----
// R4: a jump list of the panel headings inside a long section (uses the .jump-nav styles).
function addJumpNav(box) {
  const heads = [...box.querySelectorAll("h3[id], .panel-head h3, .panel h3")].filter((h) => h.textContent.trim() && !h.classList.contains("sr-only"));
  if (heads.length < 3 || box.querySelector(":scope > .jump-nav")) return;
  heads.forEach((h, i) => { if (!h.id) h.id = `jn-${box.closest("[data-sec]")?.dataset.sec || "s"}-${i}`; });
  const nav = document.createElement("nav");
  nav.className = "jump-nav jump-nav-bar";
  nav.setAttribute("aria-label", "Jump to a part of this section");
  nav.innerHTML = heads.map((h) => `<a class="jump-link" href="#${h.id}" data-jump="${h.id}">${esc(h.textContent.trim())}</a>`).join("");
  nav.addEventListener("click", (e) => { const a = e.target.closest("[data-jump]"); if (!a) return; e.preventDefault(); document.getElementById(a.dataset.jump)?.scrollIntoView({ behavior: "smooth", block: "start" }); });
  box.prepend(nav);
}
const DOC_SECTIONS = TABS.filter(([k]) => k !== "options");
function mountDocument(body, tctx, target, base) {
  const { symbol } = tctx;
  body.innerHTML = DOC_SECTIONS.map(([k, label]) => `
    <section class="rdoc-sec" id="sec-${k}" data-sec="${k}" aria-labelledby="sech-${k}">
      ${k === "overview" ? `<h3 class="sr-only" id="sech-${k}">${label}</h3>` : `<h3 class="rdoc-h" id="sech-${k}">${label}</h3>`}
      <div class="rdoc-sec-body">${k === "overview" ? "" : skeleton("rows", { rows: 3, label: `Loading ${label.toLowerCase()}` })}</div>
    </section>`).join("") + `<p class="rdoc-end muted small">The options chain has its own page: <a href="${base}/options">Options</a></p>`;

  const done = new Set();
  const SECTION_MS = 15000; // a section that has not rendered by then gets an error and a Retry, not a spinner
  const label = (k) => (TABS.find(([t]) => t === k)?.[1] || k).toLowerCase();
  const renderSection = async (k) => {
    if (done.has(k)) return;
    done.add(k);
    const box = body.querySelector(`#sec-${k} .rdoc-sec-body`);
    if (!box) return;
    // Each attempt renders into its own holder, so a slow attempt that finishes after a timeout or a retry writes to a
    // detached node instead of over the newer content.
    const holder = document.createElement("div");
    holder.className = "rdoc-attempt";
    box.innerHTML = "";
    box.append(holder); // attached before the section runs, so code that looks elements up by id finds them
    // Keep a loading skeleton in place until the section has content, so the reader never sees a blank block.
    if (k !== "overview") holder.innerHTML = skeleton("rows", { rows: 3, label: `Loading ${label(k)}` });
    const work = (async () => {
      if (k === "overview") {
        renderOverview(holder, tctx);
        if (can("member")) {
          const mem = document.createElement("section");
          holder.querySelector(".research-layout")?.before(mem);
          import("./research/dossierCard.js").then((m) => mem.isConnected && m.render(mem, { symbol: tctx.symbol })).catch(() => mem.remove());
        }
      } else if (k === "thesis") renderThesisTab(holder, tctx);
      else {
        const mod = await TAB_LOADERS[k]();
        await mod.render(holder, tctx);
      }
    })();
    let timer;
    const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error("timeout"), { code: "section-timeout" })), SECTION_MS); });
    const fail = (err) => {
      holder.remove();
      const timedOut = err?.code === "section-timeout";
      box.innerHTML = errorState({ title: timedOut ? `${label(k)[0].toUpperCase()}${label(k).slice(1)} is taking too long to load.` : `Couldn't load ${label(k)}.`, detail: timedOut ? "A data source is slow or unreachable right now. The rest of the page is unaffected." : err?.message, retryId: `sec-${k}` });
      bindRetry(box, `sec-${k}`, () => { done.delete(k); box.innerHTML = skeleton("rows", { rows: 3, label: `Loading ${label(k)}` }); renderSection(k); });
    };
    try {
      await Promise.race([work, timeout]);
      if (!box.isConnected) return;
      if (["overview", "financials", "valuation"].includes(k)) addJumpNav(holder);
    } catch (err) {
      if (box.isConnected) fail(err);
    } finally { clearTimeout(timer); }
  };

  renderSection("overview");
  if (target !== "overview") {
    // Deep link (e.g. an alert): go to the section now, while it loads, then settle on it again once it has content
    // (the page grows as sections fill in) and highlight it so the reader can see where they landed.
    const sec = () => body.querySelector(`#sec-${target}`);
    requestAnimationFrame(() => sec()?.scrollIntoView({ block: "start" }));
    renderSection(target).then(() => {
      const el2 = sec();
      if (!el2) return;
      el2.scrollIntoView({ block: "start" });
      el2.classList.add("is-target");
      el2.querySelector(".rdoc-h")?.setAttribute("tabindex", "-1");
      el2.querySelector(".rdoc-h")?.focus({ preventScroll: true });
      setTimeout(() => el2.classList.remove("is-target"), 3500);
    });
  }
  // Sections render a screen ahead of the reader.
  const lazy = new IntersectionObserver((entries) => entries.forEach((e) => {
    if (e.isIntersecting) { renderSection(e.target.dataset.sec); lazy.unobserve(e.target); }
  }), { rootMargin: "800px 0px" });
  body.querySelectorAll(".rdoc-sec").forEach((sec) => lazy.observe(sec));

  // The outline jumps without reloading the page and follows the reader as they scroll.
  const links = [...document.querySelectorAll(".rdoc-link")];
  const mark = (k) => links.forEach((a) => (a.dataset.sec === k ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current")));
  links.forEach((a) => a.addEventListener("click", (e) => {
    if (a.dataset.sec === "options" || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    renderSection(a.dataset.sec);
    body.querySelector(`#sec-${a.dataset.sec}`)?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    history.replaceState(null, "", a.getAttribute("href"));
    mark(a.dataset.sec);
  }));
  const spy = new IntersectionObserver((entries) => {
    const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
    if (top) mark(top.target.dataset.sec);
  }, { rootMargin: "-10% 0px -70% 0px" });
  body.querySelectorAll(".rdoc-sec").forEach((sec) => spy.observe(sec));
  const stop = () => { lazy.disconnect(); spy.disconnect(); window.removeEventListener("hashchange", stop); };
  window.addEventListener("hashchange", stop);
}

// The header's overflow menu: one vertical list of buttons. Built on open so Follow shows its current state.
function openMoreMenu(anchor, { symbol, price, owned, watched, unlocked }) {
  const item = (id, ic, label, attrs = "") => `<button type="button" class="menu-item" id="${id}" ${attrs}>${icon(ic, { size: 16 })}<span>${label}</span></button>`;
  const html = `<div class="menu-list">
    ${!owned && !watched && unlocked ? item("watchBtn", "eye", "Add to watchlist") : ""}
    ${!owned && unlocked ? item("addPosBtn", "plus", "Add to holdings") : ""}
    ${item("copyLinkBtn", "external-link", "Copy link")}
  </div>`;
  const pop = openPopover({ anchor, content: html, label: "More actions", placement: "bottom-end", width: 220 });
  const q = (id) => pop.el.querySelector(`#${id}`);

  q("copyLinkBtn").addEventListener("click", async () => {
    pop.close();
    try {
      await navigator.clipboard.writeText(location.href);
      toast("Link copied.");
    } catch {
      toast("Couldn't copy. Use the address bar.", { type: "error" });
    }
  });
  // Pulls in holdings.js (the biggest view file) only on the rare click that needs its
  // dialog, instead of every Research page visit paying for it.
  q("addPosBtn")?.addEventListener("click", async () => {
    pop.close({ returnFocus: false });
    const { openPositionDialog } = await import("./holdings.js");
    openPositionDialog(null, { symbol, lastPrice: price ?? "" });
  });
  q("watchBtn")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await api("/api/watchlist", { method: "POST", body: JSON.stringify({ symbol, sourcedFrom: "research page" }) });
      invalidateContext(); // also clears this page's cache, so the next visit shows "Watching"
      pop.close();
      el("headPills")?.insertAdjacentHTML("beforeend", `<span class="badge badge-watch">Watching</span>`);
      toast(`${symbol} added to the watchlist.`, { type: "success" });
    } catch (err) {
      btn.disabled = false;
      toast(err.message, { type: "error" });
    }
  });
}
