import { el, esc, fmtUSD, fmtPct, lowBasisBadge, api, can, toast, getPref, setPref, confirmAction, lockedHint, signed, sortHeader, sortRows, bindSort, pageHead, invalidateContext, subTabs, icon, errorState, bindRetry, skeleton } from "../shared.js";
import { askChips, suggestionsFor } from "../ai.js";
import { openPopover } from "../ui/popover.js";
import { bindTableTools, htmlText, copyLinkHtml, bindCopyLink, setView } from "../ui/table.js";
import { readViewState } from "../ui/tableData.js";
import { explainBtn, wireExplain } from "../ui/explain.js";
import { PORTFOLIO_TABS } from "./portfolioTabs.js";
import { alertHref, ICON, TAB } from "./alerts.js";
import { crowdingPanelHtml, loadCrowdingPanel } from "./crowdingPanel.js";
import { noteCounts, noteMarker } from "../notes.js";
import { CHIPS, chipMatch, chipCounts, sinceText, costBasisNote, stepSymbol } from "../ui/holdingsKit.js";

export const title = "Portfolio";

const state = { positions: [], quotes: {}, market: null, sort: { key: "marketValue", dir: -1 }, filter: "", signals: {}, signalsLoaded: false, period: "all", bases: null, basesError: null, cash: null, summary: null, dividends: null, selected: null, hover: null, chip: null, picked: new Set(), bars: {}, theses: {} };

// Time frames for the gain columns and summary. "all" = since purchase (vs cost basis);
// "1d" = live day change; the rest compare the live price with the close before the frame
// started (bases from /api/portfolio/period-bases), at today's share counts.
const PERIODS = [["1d", "1D", "today"], ["5d", "5D", "last 5 days"], ["1m", "1M", "last month"], ["3m", "3M", "last 3 months"], ["ytd", "YTD", "year to date"], ["1y", "1Y", "last year"], ["all", "All", "since purchase"]];
const periodLabel = (k) => PERIODS.find(([p]) => p === k)?.[2] || "";

async function loadBases() {
  if (state.bases || ["all", "1d"].includes(state.period)) return;
  try {
    state.bases = await api("/api/portfolio/period-bases");
    state.basesError = null;
  } catch (err) {
    state.basesError = err.message;
  }
  if (el("tbody")) renderTable();
}

// Gain for the selected frame: { gain, gainPct, baseValue } (nulls when unknown).
function periodFigures(p) {
  if (state.period === "all") return { gain: p.marketValue - p.totalCost, gainPct: p.totalCost ? ((p.marketValue - p.totalCost) / p.totalCost) * 100 : null, baseValue: p.totalCost };
  if (state.period === "1d") return { gain: p.dayChange, gainPct: p.dayChangePct, baseValue: p.prevValue ?? null };
  const base = state.bases?.bySymbol?.[p.symbol]?.[state.period]?.close;
  if (!Number.isFinite(base) || base <= 0 || !Number.isFinite(p.lastPrice)) return { gain: null, gainPct: null, baseValue: null };
  return { gain: (p.lastPrice - base) * p.shares, gainPct: (p.lastPrice / base - 1) * 100, baseValue: base * p.shares };
}

// Small badges summarizing the background-computed signals for one holding (insider,
// short-pressure, estimate revisions, red flags, filing changes, activist filings), each
// linking to the research tab that explains it. Dot color follows alert level.
function signalBadges(symbol) {
  const sig = state.signals[symbol];
  if (!sig?.badges?.length) return "";
  const seen = new Set();
  const badges = sig.badges.filter((b) => (seen.has(b.type) ? false : (seen.add(b.type), true)));
  // Attention spikes are explained by the panel further down this page; the rest by a research tab.
  const chip = (b, attrs) => `<a class="sig-chip sig-chip-${esc(b.level)}" ${attrs} aria-label="${esc(b.title)}" data-tip="${esc(b.title)}" title="${esc(b.title)}">${ICON[b.type] || icon("flag", { size: 16 })}</a>`;
  return badges.map((b) => b.type === "crowding"
    ? chip(b, `href="#crowdPanel-h" data-scroll-to="crowdPanel-h"`)
    : chip(b, `href="#/research/${encodeURIComponent(symbol)}${TAB[b.type] || ""}"`)).join("");
}

// Value, price, weight (of NAV incl. cash) and the day's move all come from the server
// (lib/metrics via /api/positions/summary), so this page shows the same numbers as Cockpit and
// Allocation. Weights arrive as fractions and are shown as percent.
function withDerived(positions) {
  return positions.map((p) => {
    const r = {
      ...p,
      live: p.priceSource === "live",
      lastPrice: p.price ?? p.lastPrice,
      marketValue: p.value ?? p.marketValue,
      dayChange: p.dayChange ?? null,
      dayChangePct: p.dayReturn == null ? null : p.dayReturn * 100,
      prevValue: p.previousClose != null ? p.previousClose * p.shares : null,
      weight: p.weight == null ? null : p.weight * 100,
    };
    return { ...r, ...periodFigures(r) };
  });
}

// Position cap from the policy settings (percent), or null when none is set: no cap label then.
const cap = () => state.summary?.maxPositionPct ?? null;
const overCap = (w) => cap() != null && w != null && Math.round(w * 10) / 10 > cap();
// Share classes of one company (GOOG + GOOGL) are checked against the cap together.
function capGroupNote(symbol) {
  const g = (state.summary?.shareClassGroups || []).find((x) => x.symbols.includes(symbol));
  if (!g) return "";
  const w = g.weight * 100;
  return ` <span class="muted small">${esc(g.label)}: ${w.toFixed(1)}% combined${overCap(w) ? ` <span class="hold-cap">above ${cap()}% cap</span>` : ""}</span>`;
}

function renderSummary(rows) {
  const totalCost = rows.reduce((s, r) => s + r.totalCost, 0);
  const totalValue = rows.reduce((s, r) => s + r.marketValue, 0);
  // NAV needs cash; until it's known show "…" rather than a total without it (N-13).
  const sum = state.summary;
  const cash = sum ? sum.cash : null;
  const portfolioTotal = sum ? sum.nav : null;
  const share = (v) => (portfolioTotal ? `${((v / portfolioTotal) * 100).toFixed(1)}% of portfolio` : "");
  const div = state.dividends;
  // Gain for the selected frame, over the positions that have a figure for it.
  const known = rows.filter((r) => r.gain != null && r.baseValue);
  const totalGain = known.reduce((s, r) => s + r.gain, 0);
  const totalBase = known.reduce((s, r) => s + r.baseValue, 0);
  const totalGainPct = totalBase ? (totalGain / totalBase) * 100 : null;
  const winners = known.filter((r) => r.gain > 0).length;
  const losers = known.filter((r) => r.gain < 0).length;
  const pending = !["all", "1d"].includes(state.period) && !state.bases;
  const since = state.bases?.starts?.[state.period];
  const gainSub = state.period === "all"
    ? `${totalGainPct == null ? "—" : signed(totalGainPct, fmtPct(totalGainPct, 1))} on ${fmtUSD(totalCost)} cost · since purchase, price only (dividends not included)`
    : `${totalGainPct == null ? "—" : signed(totalGainPct, fmtPct(totalGainPct))}${since ? ` since the ${since} close` : ""} · today's shares, price only${known.length < rows.length ? ` · ${rows.length - known.length} without data` : ""}`;
  // Day change as a share of yesterday's NAV (cash included), the same fundDay() as Today and Cockpit.
  const fd = sum?.fundDay;
  const dayChange = fd?.change ?? null;
  const dayPct = fd?.pctOfNAV == null ? null : fd.pctOfNAV * 100;

  const topFive = [...rows].sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0)).slice(0, 5).reduce((t, r) => t + (r.weight ?? 0), 0);

  const fig = (label, value, sub = "") => `<div class="hold-fig"><div class="hold-fig-label">${label}</div><div class="hold-fig-value">${value}</div>${sub ? `<div class="hold-fig-sub">${sub}</div>` : ""}</div>`;
  el("summary").innerHTML =
    fig(`Net asset value${explainBtn("nav", [["Invested", portfolioTotal == null || cash == null ? "—" : fmtUSD(portfolioTotal - cash)], ["Cash", cash == null ? "—" : fmtUSD(cash)], ["NAV", portfolioTotal == null ? "—" : fmtUSD(portfolioTotal)]])}`, portfolioTotal == null ? `<span class="muted">…</span>` : fmtUSD(portfolioTotal), dayChange != null ? `${dayLabel()} ${signed(dayChange, fmtUSD(dayChange))}${dayPct != null ? ` (${fmtPct(dayPct)})` : ""}${fd.covered < fd.total ? ` · ${fd.covered} of ${fd.total} priced` : ""}` : "Invested + cash") +
    fig((state.period === "all" ? "Total gain" : `Gain, ${esc(periodLabel(state.period))}`) + (state.period === "all" ? explainBtn("totalGain", [["Total cost", fmtUSD(totalCost)], ["Gain", fmtUSD(totalGain)]]) : ""),
      pending ? `<span class="muted">${state.basesError ? "Unavailable" : "…"}</span>` : signed(totalGain, fmtUSD(totalGain)),
      pending ? (state.basesError ? esc(state.basesError) : "Fetching price history") : gainSub) +
    fig(`Cash${explainBtn("cashWeight", [["Cash", cash == null ? "—" : fmtUSD(cash)], ["NAV", portfolioTotal == null ? "—" : fmtUSD(portfolioTotal)]])}`, cash == null ? "…" : fmtUSD(cash), cash == null ? "" : share(cash)) +
    fig("Dividends, next 12 months", div ? fmtUSD(div.totals.annualIncome) : `<span class="muted">${state.dividendsFailed ? "Unavailable" : "…"}</span>`, div ? `<a href="#/dividends">${fmtUSD(div.totals.receivedSinceStart)} in the ledger since tracking began</a> · ${fmtUSD(div.totals.importedBeforeTracking)} imported (before tracking, not in that total)` : "");
  el("summaryMore").innerHTML = `
    <span>${rows.length} positions · ${share(totalValue).replace(" of portfolio", "")} invested</span>
    <span>${pending ? "…" : `${winners} up, ${losers} down`} ${state.period === "all" ? "vs cost" : esc(periodLabel(state.period))}</span>
    <span>Top 5 are ${portfolioTotal == null ? "…" : `${topFive.toFixed(1)}%`} of the fund</span>`;
}

// Concentration view: the biggest weights as labelled bars (a list, so it reads fine
// without the visual), with a gentle flag on any name above the policy cap (when one is set).
function renderConcentration(rows) {
  const top = [...rows].filter((r) => r.weight != null).sort((a, b) => b.weight - a.weight).slice(0, 8);
  const max = top[0]?.weight || 1;
  if (!el("concentration")) return;
  el("concentration").innerHTML = `
    <h3 class="hold-aside-title">Largest positions</h3>
    <ol class="bar-list">
      ${top.map((r) => `
        <li>
          <a href="#/research/${encodeURIComponent(r.symbol)}" class="bar-label">${esc(r.symbol)}</a>
          <span class="bar-track" aria-hidden="true"><span class="bar-fill ${overCap(r.weight) ? "bar-warn" : ""}" style="width:${(r.weight / max) * 100}%"></span></span>
          <span class="bar-value">${r.weight.toFixed(1)}%</span>
        </li>`).join("")}
    </ol>
    ${state.summary?.cashWeight != null ? `<p class="muted small">Cash ${(state.summary.cashWeight * 100).toFixed(1)}% · weights are of fund value incl. cash ${explainBtn("weight")}${cap() != null ? ` · cap ${cap()}%` : ""}</p>` : ""}`;
}

// Table columns the member can show or hide (the ticker always shows). A column with
// nothing in it (no signals, no dividends) starts hidden unless the member chose otherwise.
const periodShort = () => PERIODS.find(([p]) => p === state.period)[1];
const COLS = [
  { key: "signals", label: "Signals", plain: true, empty: (rows) => state.signalsLoaded && !rows.some((r) => state.signals[r.symbol]?.badges?.length),
    cell: (r) => `<td class="signals-cell">${signalBadges(r.symbol)}</td>` },
  { key: "weight", label: "Weight", cell: (r) => `<td>${r.weight == null ? `<span class="muted">—</span>` : `${r.weight.toFixed(1)}%`}</td>` },
  { key: "shares", label: "Shares", cell: (r) => `<td>${r.shares.toLocaleString()}</td>` },
  { key: "lastPrice", label: "Price", cell: (r) => `<td>${fmtUSD(r.lastPrice)}${r.live ? "" : `<span class="stale-dot" tabindex="0" role="img" title="Live price unavailable, showing the last saved price${r.asOf ? ` (${esc(String(r.asOf).slice(0, 10))})` : ""}" aria-label="saved price, not live${r.asOf ? `, from ${esc(String(r.asOf).slice(0, 10))}` : ""}">*</span>`}</td>` },
  { key: "dayChangePct", label: "Day", cell: (r) => `<td>${r.dayChangePct == null ? `<span class="muted">—</span>` : signed(r.dayChangePct, fmtPct(r.dayChangePct))}</td>` },
  { key: "avgCost", label: "Avg cost", cell: (r) => `<td>${fmtUSD(r.avgCost)}</td>` },
  { key: "marketValue", label: "Market value", cell: (r) => `<td>${fmtUSD(r.marketValue)}</td>` },
  { key: "gain", label: () => (state.period === "all" ? "Gain $" : `Gain $ (${periodShort()})`), cell: (r) => `<td>${r.gain == null ? `<span class="muted">—</span>` : signed(r.gain, fmtUSD(r.gain))}</td>` },
  { key: "gainPct", label: () => (state.period === "all" ? "Gain %" : `Gain % (${periodShort()})`), cell: (r) => `<td>${r.gainPct == null ? `<span class="muted">—</span>` : signed(r.gainPct, fmtPct(r.gainPct, 1))}${state.period === "all" ? lowBasisBadge(r.gainPct) : ""}</td>` },
  { key: "divIncome", label: "Div. imported (before tracking)", empty: (rows) => !rows.some((r) => r.divIncome), cell: (r) => `<td>${fmtUSD(r.divIncome)}</td>` },
];
const colLabel = (c) => (typeof c.label === "function" ? c.label() : c.label);
const savedCols = () => { const v = getPref("holdingsColumns", {}); return v && typeof v === "object" ? v : {}; };
// Why a column is hidden: "chosen" (member turned it off), "empty" (nothing in it), or null (shown).
function hiddenReason(c, all) {
  const chosen = savedCols()[c.key];
  if (chosen === true) return null;
  if (chosen === false) return "chosen";
  return c.empty?.(all) ? "empty" : null;
}

function renderColumnsButton(all) {
  const btn = el("columnsBtn");
  if (!btn) return;
  const n = COLS.filter((c) => hiddenReason(c, all)).length;
  btn.innerHTML = `${icon("sliders", { size: 16 })} Columns${n ? ` <span class="cols-count">${n} hidden</span>` : ""}`;
}

function openColumnsMenu(anchor) {
  const box = document.createElement("div");
  box.className = "cols-menu";
  const draw = () => {
    const all = withDerived(state.positions);
    box.innerHTML = `<p class="small muted">Choose which columns to show. Ticker always shows.</p>
      ${COLS.map((c) => `<label class="check cols-row"><input type="checkbox" data-col="${c.key}" ${hiddenReason(c, all) ? "" : "checked"} /> ${esc(colLabel(c))}${hiddenReason(c, all) === "empty" ? ` <span class="muted small">(empty)</span>` : ""}</label>`).join("")}
      <button type="button" class="btn-link small" data-cols-reset>Reset to default</button>`;
  };
  draw();
  box.addEventListener("change", (e) => {
    const k = e.target.dataset?.col;
    if (!k) return;
    setPref("holdingsColumns", { ...savedCols(), [k]: e.target.checked });
    renderTable();
  });
  box.addEventListener("click", (e) => {
    if (!e.target.closest("[data-cols-reset]")) return;
    setPref("holdingsColumns", {});
    renderTable();
    draw();
  });
  openPopover({ anchor, content: box, label: "Table columns", placement: "bottom-end", width: 260 });
}

// Rows after the text filter and the quick chip, in the table's sort order.
function shownRows(all = withDerived(state.positions)) {
  let rows = all;
  if (state.filter) {
    const f = state.filter.toUpperCase();
    rows = rows.filter((r) => r.symbol.toUpperCase().includes(f) || (r.notes || "").toUpperCase().includes(f));
  }
  if (state.chip) rows = rows.filter((r) => chipMatch(state.chip, r, { cap: cap() }));
  return sortRows(rows, state.sort);
}

function renderChips(all) {
  const box = el("holdChips");
  if (!box) return;
  const n = chipCounts(all, { cap: cap() });
  box.innerHTML = CHIPS.filter(([k]) => k !== "overcap" || cap() != null).map(([k, label]) => `<button type="button" class="chip${state.chip === k ? " is-on" : ""}" data-chip="${k}" aria-pressed="${state.chip === k}">${label} <span class="muted small">${n[k]}</span></button>`).join("") + (state.chip ? ` <button type="button" class="btn-link small" data-chip="">Clear</button>` : "");
  const since = el("periodSince");
  if (since) since.textContent = `Gains ${sinceText(state.period, state.bases?.starts, dayLabel())}`;
}

function renderBulk() {
  const bar = el("bulkBar");
  if (!bar) return;
  const n = state.picked.size;
  bar.hidden = !n;
  bar.innerHTML = n ? `<span class="small">${n} selected</span> <button type="button" class="btn btn-sm" data-bulk="list">Add to list</button> <button type="button" class="btn btn-ghost btn-sm" data-bulk="export">Export selected</button> <button type="button" class="btn-link small" data-bulk="clear">Clear</button>` : "";
}

function renderTable() {
  const unlocked = can("trade");
  const all = withDerived(state.positions);
  const rows = shownRows(all);
  for (const s of [...state.picked]) if (!all.some((r) => r.symbol === s)) state.picked.delete(s);
  if (/^#\/?(\?|$)/.test(location.hash)) setView({ period: state.period, sort: `${state.sort.dir === -1 ? "-" : ""}${state.sort.key}`, q: state.filter }, { period: "all", sort: "-marketValue", q: "" });

  renderSummary(all);
  renderConcentration(all);
  renderStaleLegend(all);
  renderChips(all);
  renderBulk();

  const s = state.sort;
  const cols = COLS.filter((c) => !hiddenReason(c, all));
  renderColumnsButton(all);
  el("thead").innerHTML = `<tr>
    <th scope="col" class="sel-col"><input type="checkbox" data-pick-all aria-label="Select all shown holdings" ${rows.length && rows.every((r) => state.picked.has(r.symbol)) ? "checked" : ""} /></th>
    ${sortHeader("symbol", "Ticker", s, { align: "left sticky-col" })}
    ${cols.map((c) => c.plain ? `<th scope="col">${esc(colLabel(c))}</th>` : sortHeader(c.key, esc(colLabel(c)), s)).join("")}
  </tr>`;

  el("tbody").innerHTML = rows.map((r) => `
    <tr data-id="${r.id}" data-symbol="${esc(r.symbol)}" class="${state.selected === r.symbol ? "is-selected" : ""}" aria-selected="${state.selected === r.symbol}">
      <td class="sel-col"><input type="checkbox" data-pick="${esc(r.symbol)}" aria-label="Select ${esc(r.symbol)}" ${state.picked.has(r.symbol) ? "checked" : ""} /></td>
      <th scope="row" class="left sticky-col">
        <button type="button" class="symbol-cell symbol-btn" data-inspect="${esc(r.symbol)}" aria-label="Show details for ${esc(r.symbol)}">${esc(r.symbol)}</button>${noteMarker(r.symbol, state.noteCounts)}${r.name ? `<div class="muted small cell-company">${esc(r.name)}</div>` : ""}
        ${r.notes ? `<div class="muted small cell-note">${esc(r.notes)}</div>` : ""}
      </th>
      ${cols.map((c) => c.cell(r)).join("")}
    </tr>
  `).join("") + cashRowHtml(cols);

  el("tableEmpty").innerHTML = rows.length
    ? ""
    : `<p class="empty">No positions match${state.filter ? ` “${esc(state.filter)}”` : " that filter"}.
        <button type="button" class="btn-link" id="clearFilter">Clear filter</button>
        or <a href="#/research/${encodeURIComponent(state.filter.toUpperCase())}">research ${esc(state.filter.toUpperCase())}</a></p>`;
  el("clearFilter")?.addEventListener("click", () => {
    el("search").value = "";
    state.filter = "";
    renderTable();
    el("search").focus();
  });
  el("filterCount").textContent = state.filter || state.chip ? `${rows.length} of ${all.length} positions shown` : "";
  if (state.selected || state.hover) renderInspector();
}

// Cash pinned under the holdings, so the Weight column totals 100%.
function cashRowHtml(cols) {
  const sum = state.summary;
  if (!sum || state.filter) return "";
  const cell = (c) => c.key === "weight" ? `<td>${sum.cashWeight == null ? "—" : `${(sum.cashWeight * 100).toFixed(1)}%`}</td>` : c.key === "marketValue" ? `<td>${fmtUSD(sum.cash)}</td>` : `<td></td>`;
  return `<tr class="cash-row"><td></td><th scope="row" class="left sticky-col">Cash</th>${cols.map(cell).join("")}</tr>`;
}

// ---- Inspector: the selected holding's details beside the table (a bottom sheet on phones) ----
const THESIS_LABEL = { intact: "On track", watch: "Watch", weakened: "Weakened", broken: "Broken", unknown: "No checks yet" };
const THESIS_DOT = { intact: "is-done", watch: "is-watch", weakened: "is-watch", broken: "is-error" };
function sparkline(bars) {
  const c = (bars || []).map((b) => b.close).filter(Number.isFinite);
  if (c.length < 2) return `<div class="hold-spark-empty muted small">No price history</div>`;
  const lo = Math.min(...c), hi = Math.max(...c), w = 288, h = 64;
  const d = c.map((v, i) => `${i ? "L" : "M"}${((i / (c.length - 1)) * w).toFixed(1)},${(4 + (1 - (v - lo) / (hi - lo || 1)) * (h - 8)).toFixed(1)}`).join("");
  return `<svg class="hold-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>`;
}
function renderInspector() {
  const box = el("holdInspector");
  if (!box) return;
  const all = withDerived(state.positions);
  const shownSym = state.selected || state.hover;
  const r = all.find((x) => x.symbol === shownSym);
  document.querySelector(".hold-layout")?.classList.toggle("has-selection", !!r);
  if (!r) { box.innerHTML = ""; box.hidden = true; return; }
  box.hidden = false;
  const s = r.symbol, enc = encodeURIComponent(s);
  const th = state.theses[s];
  const bars = state.bars[s];
  box.innerHTML = `
    <div class="hold-insp-head"><span class="hold-insp-sym">${esc(s)}</span>${state.selected ? "" : ` <span class="muted small">preview, click to pin</span>`}
      <button type="button" class="icon-btn" data-step="-1" aria-label="Previous holding (k)" title="Previous holding (k)">${icon("arrow-up", { size: 16 })}</button><button type="button" class="icon-btn" data-step="1" aria-label="Next holding (j)" title="Next holding (j)">${icon("arrow-down", { size: 16 })}</button>
      <button type="button" class="icon-btn" data-inspect-close aria-label="Close details">${icon("x", { size: 16 })}</button></div>
    <div class="hold-insp-sec">
      <div class="hold-insp-price num">${fmtUSD(r.lastPrice)} ${r.dayChangePct == null ? "" : `<span class="small">${signed(r.dayChangePct, fmtPct(r.dayChangePct))}</span>`}</div>
      ${bars === undefined ? `<div class="hold-spark-empty muted small">Loading chart…</div>` : sparkline(bars)}
      <div class="muted small">3 months</div>
    </div>
    <div class="hold-insp-sec hold-insp-links small"><a href="#/research/${enc}">Research</a> · ${can("trade") ? `<a href="#/transactions?symbol=${enc}">Record trade</a> · ` : ""}<a href="#/research/${enc}/thesis?alert=1">Alert</a> · <a href="#/pitches/new/${enc}">Pitch</a> · <button type="button" class="btn-link small" data-insp-list="${esc(s)}">Add to list</button></div>
    <div class="hold-insp-sec"><dl class="hold-kv">
      <dt>Shares</dt><dd>${r.shares.toLocaleString()}</dd>
      <dt>Value</dt><dd>${fmtUSD(r.marketValue)}</dd>
      <dt>Avg cost</dt><dd>${fmtUSD(r.avgCost)}</dd>
      <dt>Weight</dt><dd>${r.weight == null ? "—" : `${r.weight.toFixed(1)}% of fund`}${overCap(r.weight) ? ` <span class="hold-cap">above ${cap()}% cap</span>` : ""}${capGroupNote(r.symbol)}</dd>
      <dt>${state.period === "all" ? "Gain" : `Gain, ${esc(periodLabel(state.period))}`}</dt><dd>${r.gain == null ? "—" : `${signed(r.gain, fmtUSD(r.gain))} <span class="small">${signed(r.gainPct, fmtPct(r.gainPct))}</span>${state.period === "all" ? lowBasisBadge(r.gainPct) : ""}`}</dd>
    </dl>${(() => { const n = costBasisNote(r); return n ? `<p class="muted small" data-basis-note>${esc(n.text)}${n.lowBasis ? ". Low-basis note: cost is far below today's price (an old or pre-split purchase), so the gain % looks very large." : ""}</p>` : ""; })()}</div>
    ${th ? `<div class="hold-insp-sec"><div class="hold-aside-title">Thesis</div>
      <div><span class="status-dot ${THESIS_DOT[th.status] || ""}"></span> ${esc(THESIS_LABEL[th.status] || th.status)}</div>
      ${th.catalysts?.next?.[0] ? `<div class="muted small">Next: ${esc(th.catalysts.next[0].title || th.catalysts.next[0].text || "")}</div>` : ""}
      <a class="small" href="#/research/${enc}/thesis">Open thesis</a></div>` : ""}
    ${r.notes ? `<div class="hold-insp-sec"><div class="hold-aside-title">Note</div><div class="small">${esc(r.notes)}</div></div>` : ""}
    <div class="hold-insp-actions">
      ${can("ai") ? `<button type="button" class="btn btn-sm" data-ask="What's the latest on ${esc(s)}, and does it change our thesis?">Ask about ${esc(s)}</button>` : ""}
      ${can("trade") ? `<button type="button" class="btn btn-sm" data-edit="${r.id}">Correct a position</button><a class="btn btn-ghost btn-sm" href="#/transactions?symbol=${encodeURIComponent(r.symbol)}">Record trade</a><button type="button" class="btn btn-ghost btn-sm" data-delete="${r.id}">Delete</button>` : ""}
    </div>`;
}
async function inspect(symbol) {
  state.selected = state.selected === symbol ? null : symbol;
  document.querySelectorAll("#tbody tr[data-symbol]").forEach((tr) => {
    const on = tr.dataset.symbol === state.selected;
    tr.classList.toggle("is-selected", on); tr.setAttribute("aria-selected", String(on));
  });
  state.hover = null;
  renderInspector();
  if (!state.selected) return;
  loadInspectorData(state.selected);
  // Narrow screens: if the sheet did not land on screen (a transformed ancestor traps position: fixed), bring it into view.
  requestAnimationFrame(() => {
    const box = el("holdInspector");
    if (!box || box.hidden || window.matchMedia?.("(min-width: 1100px)").matches) return;
    const r = box.getBoundingClientRect();
    if (r.top >= innerHeight - 40 || r.bottom <= 0) box.scrollIntoView({ block: "end", behavior: "smooth" });
  });
}
function loadInspectorData(s) {
  if (state.bars[s] === undefined) api(`/api/research/${encodeURIComponent(s)}/bars?frame=3M`).then((r) => { state.bars[s] = r.bars || []; }).catch(() => { state.bars[s] = []; }).then(() => (state.selected || state.hover) === s && renderInspector());
  if (can("ai") && !(s in state.theses)) api(`/api/theses/${encodeURIComponent(s)}`).then((r) => { state.theses[s] = r?.summary || null; }).catch(() => { state.theses[s] = null; }).then(() => (state.selected || state.hover) === s && renderInspector());
}
function stepInspector(dir) {
  const next = stepSymbol(shownRows().map((r) => r.symbol), state.selected, dir);
  if (!next) return;
  state.selected = null;
  inspect(next);
  document.querySelector(`#tbody tr[data-symbol="${CSS.escape(next)}"]`)?.scrollIntoView({ block: "nearest" });
}

async function loadSummary() {
  const sum = await api("/api/positions/summary");
  state.summary = sum;
  state.positions = sum.positions;
  state.cash = sum.cash;
}

async function loadPositions() {
  await loadSummary();
  state.bases = null; // a new or removed position changes the symbol list
  renderTable();
  loadBases();
}

// ---- Live prices ----

// The quote's daily change is today's move only while the regular session is running or just
// closed; before the open it still describes the previous session.
function dayLabel() {
  return ["REGULAR", "POST"].includes(state.market?.marketState) ? "today" : "last session";
}

const LIVE_STATES = new Set(["REGULAR", "PRE", "POST"]);
const STATE_LABEL = { REGULAR: "Market open", PRE: "Pre-market", POST: "After hours", CLOSED: "Market closed", PREPRE: "Market closed", POSTPOST: "Market closed" };

// H5: rows priced from stored prices carry an asterisk; this says what it means and how old.
function renderStaleLegend(rows) {
  const box = el("staleLegend");
  if (!box) return;
  const stale = rows.filter((r) => r.lastPrice != null && !r.live);
  if (!stale.length) { box.hidden = true; box.textContent = ""; return; }
  const dates = stale.map((r) => String(r.asOf || "").slice(0, 10)).filter(Boolean).sort();
  const when = dates.length ? (dates[0] === dates.at(-1) ? ` from ${dates[0]}` : ` from ${dates[0]} to ${dates.at(-1)}`) : "";
  box.hidden = false;
  box.textContent = `* ${stale.length} of ${rows.length} prices are the last saved price${when}, not live. Hover or Tab to the asterisk for that row's date.`;
}

function marketLine() {
  const m = state.market;
  if (!m) return "Loading prices…";
  if (m.error) return `<span class="live-dot" aria-hidden="true"></span>Showing last saved prices (live feed unavailable). <button type="button" class="btn-link" id="retryQuotes">Retry</button>${m.checkedAt ? ` <span class="muted">Last tried ${esc(new Date(m.checkedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }))}.</span>` : ""}`;
  const t = m.asOf ? new Date(m.asOf).toLocaleString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", month: "short", day: "numeric" }) : null;
  const live = LIVE_STATES.has(m.marketState);
  return `<span class="live-dot ${live ? "on" : ""}" aria-hidden="true"></span>${STATE_LABEL[m.marketState] || "Live prices"}${t ? ` · prices as of ${t} ET` : ""}${live ? " · updates every minute" : ""}`;
}

async function refreshQuotes() {
  const symbols = state.positions.map((p) => p.symbol);
  if (!symbols.length) return;
  // Quotes give the market state line; the numbers come from the server summary.
  const [q] = await Promise.allSettled([api(`/api/quotes?symbols=${encodeURIComponent(symbols.join(","))}`), loadSummary()]);
  if (q.status === "fulfilled") {
    state.quotes = q.value.quotes;
    state.market = { marketState: q.value.marketState, asOf: q.value.asOf };
  } else {
    state.market = { error: q.reason?.message || "unavailable", checkedAt: Date.now() };
  }
  if (!el("tbody")) return; // navigated away
  // Re-render without losing the user's place: keep focus on the same control.
  const active = document.activeElement;
  const key = active?.closest?.("#table") ? (active.dataset.edit && `[data-edit="${active.dataset.edit}"]`) || (active.dataset.delete && `[data-delete="${active.dataset.delete}"]`) || (active.dataset.sort && `.sort-btn[data-sort="${active.dataset.sort}"]`) || (active.getAttribute("href") && `a[href="${active.getAttribute("href")}"]`) : null;
  renderTable();
  if (key) document.querySelector(`#table ${key}`)?.focus();
  el("marketLine").innerHTML = marketLine();
  el("retryQuotes")?.addEventListener("click", (e) => { e.currentTarget.disabled = true; e.currentTarget.textContent = "Retrying…"; refreshQuotes(); });
}

let pollTimer = null;
function startPolling() {
  clearTimeout(pollTimer);
  const tick = async () => {
    if (!el("tbody")) return; // stop once the user leaves the page
    const dialogOpen = document.querySelector("dialog[open]");
    if (document.visibilityState === "visible" && !dialogOpen) await refreshQuotes();
    const live = LIVE_STATES.has(state.market?.marketState);
    pollTimer = setTimeout(tick, live ? 60 * 1000 : 10 * 60 * 1000);
  };
  pollTimer = setTimeout(tick, 60 * 1000);
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && el("tbody")) refreshQuotes();
});

// "Needs attention": grouped by type, one compact line each, the suggested action once per group.
const ATT_GROUPS = {
  earnings: { head: "Earnings this week", icon: "calendar", action: "Assign someone to cover each call." },
  crowding: { head: "Attention spikes", icon: "megaphone", action: "Check the Attention spikes panel below." },
  insider: { head: "Insider activity", icon: "user" },
  policy: { head: "Policy", icon: "alert" },
  vote: { head: "Open votes", icon: "vote", action: "Cast your vote on each pitch page." },
  tripwire: { head: "Exit tripwires", icon: "flag" },
  price: { head: "Price alerts", icon: "target" },
  target: { head: "Price targets", icon: "target" },
  short: { head: "Short pressure", icon: "arrow-down" },
  revision: { head: "Estimate revisions", icon: "pencil" },
  filingchange: { head: "Filing changes", icon: "doc" },
  redflag: { head: "Red flags", icon: "flag" },
  activist: { head: "Activist filings", icon: "percent" },
};
const ATT_SHOW = 3;

function attentionHtml(alerts) {
  const groups = new Map();
  for (const a of alerts) {
    if (!groups.has(a.type)) groups.set(a.type, []);
    groups.get(a.type).push(a);
  }
  // Groups with something that needs action first.
  const order = [...groups.entries()].sort((x, y) => (y[1].some((a) => a.level === "action") - x[1].some((a) => a.level === "action")));
  return order.map(([type, items], i) => {
    const g = ATT_GROUPS[type] || { head: type, icon: "flag" };
    const line = (a) => {
      const href = alertHref(a);
      const detail = (a.detail || "").replace(/\s*Assign someone to cover the call\.?/, "").trim();
      return `<li class="att-item att-${esc(a.level)}">
        <span class="att-icon">${icon(g.icon, { size: 16 })}</span>
        <span class="att-text">${href ? `<a href="${href}">${esc(a.title)}</a>` : esc(a.title)}${detail ? ` <span class="muted small">${esc(detail)}</span>` : ""}</span>
        <span class="sr-only">${a.level === "action" ? "Needs action" : "For awareness"}</span>
      </li>`;
    };
    return `<details class="att-group"${i < 1 || items.some((a) => a.level === "action") ? " open" : ""}>
      <summary><span class="att-head">${esc(g.head)}</span> <span class="count-pill">${items.length}</span></summary>
      ${g.action ? `<p class="att-action small muted">${esc(g.action)}</p>` : ""}
      <ul class="att-list">${items.slice(0, ATT_SHOW).map(line).join("")}</ul>
      ${items.length > ATT_SHOW ? `<p class="small att-more"><a href="#/alerts">${items.length - ATT_SHOW} more…</a></p>` : ""}
    </details>`;
  }).join("");
}

async function loadAlertPreview() {
  const box = el("alertPreview");
  try {
    const { alerts } = await api("/api/alerts");
    if (!el("alertPreview")) return;
    box.innerHTML = alerts.length
      ? attentionHtml(alerts)
      : `<p class="muted small">Nothing needs attention. <a href="#/screener">Find new ideas →</a></p>`;
  } catch {
    if (el("alertPreview")) box.innerHTML = `<p class="muted small">Alerts unavailable right now.</p>`;
  }
}

// ---- Add / edit dialog ----

// Adding a holding is recording a buy (one write path: it moves cash and the ledger too). Editing a row
// is "Correct a position": it fixes the holding only and never touches cash or the ledger.
export function recordBuyLink(prefill = {}) {
  const q = new URLSearchParams({ type: "buy" });
  if (prefill.symbol) q.set("symbol", String(prefill.symbol).toUpperCase());
  if (prefill.lastPrice) q.set("price", prefill.lastPrice);
  return `#/transactions?${q}`;
}

export function openPositionDialog(position, prefill = {}) {
  if (!position) { location.hash = recordBuyLink(prefill); return; }
  wireGlobalOnce();
  const form = el("posForm");
  form.reset();
  clearErrors(form);
  el("dialogTitle").textContent = `Correct ${position.symbol}`;
  if (!el("posCorrectNote")) {
    const note = document.createElement("p");
    note.id = "posCorrectNote";
    note.className = "muted small";
    note.textContent = "Fixes this holding only (shares, cost, dividends imported from Schwab). It does not change cash or the ledger. To record a purchase or sale, use Record a buy or Transactions.";
    el("dialogTitle").after(note);
  }
  form.id.value = position?.id || "";
  const src = position || prefill;
  for (const key of ["symbol", "shares", "lastPrice", "avgCost", "totalCost", "marketValue", "divIncome", "notes"]) {
    if (form[key] && src[key] !== undefined && src[key] !== null) form[key].value = src[key];
  }
  el("dialog").showModal();
  (position ? form.shares : form.symbol.value ? form.shares : form.symbol).focus();
}

function clearErrors(form) {
  form.querySelectorAll(".field-error").forEach((n) => (n.textContent = ""));
  form.querySelectorAll("[aria-invalid]").forEach((n) => n.removeAttribute("aria-invalid"));
}

function fieldError(form, name, message) {
  form[name].setAttribute("aria-invalid", "true");
  el(`err-${name}`).textContent = message;
}

const num = (v) => (v === "" || v === null ? null : parseFloat(v));

let wired = false;

// Wires listeners on elements OUTSIDE #view (the dialog lives in index.html and persists
// across route changes), so this only needs to run once per page load.
function wireGlobalOnce() {
  if (wired) return;
  wired = true;

  el("cancelBtn").addEventListener("click", () => el("dialog").close());

  el("posForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    clearErrors(form);
    const id = form.id.value;
    const symbol = form.symbol.value.trim().toUpperCase();
    const shares = num(form.shares.value);
    const avgCost = num(form.avgCost.value) ?? 0;
    const lastPrice = num(form.lastPrice.value) ?? 0;

    let bad = false;
    if (!/^[A-Z0-9.\-]{1,10}$/.test(symbol)) { fieldError(form, "symbol", "Enter a ticker like AAPL or BRK.B."); bad = true; }
    if (shares === null || !(shares > 0)) { fieldError(form, "shares", "Shares must be greater than 0."); bad = true; }
    if (bad) {
      form.querySelector("[aria-invalid]").focus();
      return;
    }

    const payload = {
      symbol,
      shares,
      lastPrice,
      avgCost,
      totalCost: num(form.totalCost.value) ?? +(shares * avgCost).toFixed(2),
      marketValue: num(form.marketValue.value) ?? +(shares * lastPrice).toFixed(2),
      divIncome: num(form.divIncome.value) ?? 0,
      notes: form.notes.value.trim(),
    };
    try {
      if (id) {
        await api(`/api/positions/${id}`, { method: "PUT", body: JSON.stringify(payload) });
      } else {
        await api("/api/positions", { method: "POST", body: JSON.stringify(payload) });
      }
      el("dialog").close();
      invalidateContext();
      toast(`${symbol} ${id ? "updated" : "added"}.`, { type: "success" });
      if (document.getElementById("tbody")) {
        await loadPositions();
        document.querySelector(`tr[data-id] .symbol-cell[href$="/${symbol}"]`)?.focus();
      } else {
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      }
    } catch (err) {
      if (/exists/i.test(err.message)) fieldError(form, "symbol", err.message);
      else toast(err.message, { type: "error" });
    }
  });
}

async function deletePosition(p) {
  const ok = await confirmAction({
    title: `Delete ${p.symbol}?`,
    body: `This removes the ${p.symbol} position (${p.shares.toLocaleString()} shares, ${fmtUSD(p.marketValue)}) from the fund's holdings.`,
    confirmLabel: "Delete position",
    danger: true,
  });
  if (!ok) return;
  try {
    await api(`/api/positions/${p.id}`, { method: "DELETE" });
    invalidateContext();
    await loadPositions();
    el("search").focus();
    const { id, updatedAt, ...restore } = p;
    toast(`${p.symbol} deleted.`, {
      action: {
        label: "Undo",
        onClick: async () => {
          await api("/api/positions", { method: "POST", body: JSON.stringify(restore) });
          invalidateContext();
          if (document.getElementById("tbody")) await loadPositions();
          toast(`${p.symbol} restored.`, { type: "success" });
        },
      },
    });
  } catch (err) {
    toast(err.message, { type: "error" });
  }
}

export async function mount(container) {
  wireExplain();
  container.innerHTML = subTabs(PORTFOLIO_TABS, "#/") + skeleton("rows", { label: "Loading holdings" });
  state.bases = null; // re-fetched per visit (server caches the histories for 6h)
  // View state: #/?period=ytd&sort=-gain&q=tech (URL first, then the saved period, then the default)
  const v0 = readViewState(location.hash, { period: "all", sort: "-marketValue", q: "" }, { period: getPref("holdingsPeriod", "all") });
  state.period = PERIODS.some(([k]) => k === v0.period) ? v0.period : "all";
  state.sort.dir = v0.sort.startsWith("-") ? -1 : 1; state.sort.key = v0.sort.replace(/^-/, "") || "marketValue";
  state.filter = v0.q;
  try {
    await loadSummary();
  } catch (err) {
    container.innerHTML = subTabs(PORTFOLIO_TABS, "#/") + pageHead("Portfolio") + errorState({ title: "Couldn't load holdings.", detail: err.message, retryId: "page" });
    bindRetry(container, "page", () => mount(container));
    return;
  }
  const unlocked = can("trade");

  container.innerHTML = `
    ${subTabs(PORTFOLIO_TABS, "#/")}
    ${pageHead(
      "Portfolio",
      `The fund's current holdings, valued at the latest prices we have. <span id="marketLine" class="market-line" role="status">${marketLine()}</span>`,
      `${copyLinkHtml()}${unlocked ? ` <a id="addBtn" class="btn btn-primary" href="#/transactions?type=buy">Record a buy</a>` : ""}`
    )}
    <div class="period-bar">
      <span class="muted small" id="periodLabel">Gains for</span>
      <div class="seg seg-sm" role="group" aria-labelledby="periodLabel">
        ${PERIODS.map(([k, short, long]) => `<button type="button" class="seg-btn" data-period="${k}" aria-pressed="${state.period === k}" title="${esc(long)}">${short}</button>`).join("")}
      </div>
    </div>
    <p class="muted small period-since" id="periodSince"></p>
    <div class="chip-row" id="holdChips" role="group" aria-label="Quick filters"></div>
    <p class="stale-legend small" id="staleLegend" role="note" hidden></p>
    <div id="trustStrip"></div>
    <section class="hold-figs" id="summary" aria-label="Portfolio summary"></section>
    <p class="hold-figs-more small muted" id="summaryMore"></p>
    <div class="hold-layout">
      <div class="hold-main">
        <section class="toolbar hold-toolbar">
          <div class="field-inline">
            <label for="search" class="sr-only">Filter holdings</label>
            <input id="search" type="search" placeholder="Filter" autocomplete="off" value="${esc(state.filter)}" />
            <span id="filterCount" class="muted small" role="status"></span>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="columnsBtn" aria-haspopup="dialog" aria-expanded="false"></button>
          <span class="table-tools" role="group" aria-label="Export"><button type="button" class="btn btn-ghost btn-sm" data-tt="csv" title="Download the holdings shown as a CSV file">CSV</button><button type="button" class="btn btn-ghost btn-sm" data-tt="tsv" title="Copy the holdings shown, ready to paste into Sheets">Copy as TSV</button></span>
          ${unlocked ? "" : lockedHint("Sign in to record trades or correct positions.", "trade")}
        </section>
        <div class="bulk-bar" id="bulkBar" hidden></div>
        <section class="table-wrap">
          <table id="table">
            <caption class="sr-only">Fund holdings. Column headers are buttons that sort the table. Pick a ticker to see its details.</caption>
            <thead id="thead"></thead>
            <tbody id="tbody"></tbody>
          </table>
          <div id="tableEmpty"></div>
        </section>
      </div>
      <aside class="hold-aside" aria-label="Details">
        <section class="hold-inspector" id="holdInspector" hidden aria-live="polite"></section>
        <div class="hold-default">
          <section class="hold-aside-sec quick-links" aria-labelledby="ql-title">
            <div class="hold-aside-head"><div id="ql-title" class="hold-aside-title" role="heading" aria-level="2">Needs attention</div><a class="small" href="#/alerts">All alerts</a></div>
            <div id="alertPreview">${skeleton("cards", { label: "Checking alerts" })}</div>
          </section>
          <section class="hold-aside-sec" id="concentration" aria-label="Largest positions"></section>
          ${askChips(suggestionsFor(null).slice(0, 3), { label: "Ask about the portfolio" })}
        </div>
      </aside>
    </div>
    ${crowdingPanelHtml("crowdPanel")}
  `;
  import("../ui/trust.js").then((m) => m.mountTrustStrip(container.querySelector("#trustStrip"), api, ["prices", "nav", "screener"])).catch(() => {});

  wireGlobalOnce();
  el("columnsBtn").addEventListener("click", (e) => openColumnsMenu(e.currentTarget));
  renderTable();
  loadAlertPreview();
  loadCrowdingPanel("crowdPanel", "holdings");
  state.dividendsFailed = false;
  refreshQuotes().then(startPolling);
  // Nothing may spin forever: after ~10 s each pending piece says it is unavailable.
  setTimeout(() => {
    if (!el("tbody")) return;
    if (!state.market) { state.market = { error: "timed out", checkedAt: Date.now() }; el("marketLine").innerHTML = marketLine(); el("retryQuotes")?.addEventListener("click", refreshQuotes); }
    if (!state.dividends) { state.dividendsFailed = true; renderTable(); }
    if (el("alertPreview")?.querySelector(".skeleton")) el("alertPreview").innerHTML = `<p class="muted small">Alerts unavailable right now.</p>`;
  }, 10000);
  api("/api/signals").then((r) => { state.signals = r.bySymbol; state.signalsLoaded = true; if (el("tbody")) renderTable(); }).catch(() => { /* badges just stay blank */ });

  loadBases();
  // 📝 next to tickers you (or the club) have notes on.
  const loadNoteMarkers = () => noteCounts().then((m) => { state.noteCounts = m; if (el("tbody")) renderTable(); });
  loadNoteMarkers();
  window.addEventListener("pif:notes-changed", loadNoteMarkers, { once: true });
  api("/api/dividends").then((d) => { state.dividends = d; if (el("tbody")) renderTable(); }).catch(() => { state.dividendsFailed = true; if (el("tbody")) renderTable(); });
  container.querySelectorAll("[data-period]").forEach((b) => b.addEventListener("click", () => {
    state.period = b.dataset.period;
    setPref("holdingsPeriod", state.period); // remembered for your account (or this browser)
    container.querySelectorAll("[data-period]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    renderTable();
    loadBases();
  }));
  bindCopyLink(container);
  bindTableTools(container.querySelector(".hold-toolbar"), {   // the existing column chooser stays; export follows it
    id: "holdings", filename: "pif-holdings", columns: () => [],
    shown: () => [{ key: "symbol", label: "Ticker", value: (r) => r.symbol }, ...COLS.filter((c) => !hiddenReason(c, withDerived(state.positions))).map((c) => ({ key: c.key, label: colLabel(c), value: (r) => htmlText(c.cell(r)) }))],
    rows: () => shownRows(),

  });
  bindSort(el("table"), state.sort, renderTable);
  el("search").addEventListener("input", (e) => {
    state.filter = e.target.value.trim();
    renderTable();
  });
  container.querySelector("#holdChips").addEventListener("click", (e) => {
    const b = e.target.closest("[data-chip]");
    if (!b) return;
    state.chip = b.dataset.chip && state.chip !== b.dataset.chip ? b.dataset.chip : null;
    renderTable();
  });
  const selectedRows = () => withDerived(state.positions).filter((r) => state.picked.has(r.symbol));
  container.querySelector("#bulkBar").addEventListener("click", async (e) => {
    const act = e.target.closest("[data-bulk]")?.dataset.bulk;
    if (act === "clear") { state.picked.clear(); renderTable(); }
    if (act === "export") {
      const { toCsv } = await import("../ui/tableData.js"); const { download } = await import("../ui/table.js");
      const cols = [{ label: "Ticker", value: (r) => r.symbol }, ...COLS.filter((c) => !c.plain).map((c) => ({ label: colLabel(c), value: (r) => htmlText(c.cell(r)) }))];
      download("pif-holdings-selected.csv", toCsv([cols.map((c) => c.label), ...selectedRows().map((r) => cols.map((c) => c.value(r)))]));
    }
    if (act === "list") {
      const { openListMenu } = await import("../listMenu.js");
      for (const r of selectedRows()) await openListMenu(e.target.closest("[data-bulk]"), r.symbol);
    }
  });
  el("tbody").addEventListener("change", (e) => {
    const sym = e.target.dataset?.pick;
    if (!sym) return;
    e.target.checked ? state.picked.add(sym) : state.picked.delete(sym);
    renderBulk();
  });
  el("thead").addEventListener("change", (e) => {
    if (!e.target.matches("[data-pick-all]")) return;
    for (const r of shownRows()) e.target.checked ? state.picked.add(r.symbol) : state.picked.delete(r.symbol);
    renderTable();
  });
  // H1: on wide screens hovering a row previews it in the inspector (pinned beside the table) until a click pins it.
  let hoverT = null;
  const wide = () => window.matchMedia?.("(min-width: 1100px)").matches;
  el("tbody").addEventListener("mouseover", (e) => {
    const tr = e.target.closest("tr[data-symbol]");
    if (!tr || state.selected || !wide() || tr.dataset.symbol === state.hover) return;
    clearTimeout(hoverT);
    hoverT = setTimeout(() => { state.hover = tr.dataset.symbol; renderInspector(); loadInspectorData(state.hover); }, 200);
  });
  el("tbody").addEventListener("mouseleave", () => { clearTimeout(hoverT); });
  document.addEventListener("keydown", (e) => {
    if (!el("tbody") || e.metaKey || e.ctrlKey || e.altKey || !state.selected) return;
    if (e.target.closest?.("input, textarea, select, [contenteditable]") || document.querySelector("dialog[open]")) return;
    if (e.key === "j") stepInspector(1); else if (e.key === "k") stepInspector(-1);
  });
  const onInspectorClick = async (e) => {
    const step = e.target.closest("[data-step]");
    if (step) { if (!state.selected) state.selected = state.hover; stepInspector(Number(step.dataset.step)); return; }
    const lst = e.target.closest("[data-insp-list]");
    if (lst) { const { openListMenu } = await import("../listMenu.js"); openListMenu(lst, lst.dataset.inspList); return; }
    if (e.target.closest("[data-inspect-close]")) { if (state.selected) inspect(state.selected); else { state.hover = null; renderInspector(); } return; }
    const editId = e.target.closest("[data-edit]")?.dataset.edit;
    const delId = e.target.closest("[data-delete]")?.dataset.delete;
    const p = state.positions.find((x) => String(x.id) === (editId || delId));
    if (p && editId) openPositionDialog(p);
    if (p && delId) deletePosition(p);
  };
  el("holdInspector").addEventListener("click", onInspectorClick);
  el("tbody").addEventListener("click", (e) => {
    const pick = e.target.closest("[data-inspect]");
    if (pick) { inspect(pick.dataset.inspect); return; }
    if (!e.target.closest("a, button, input") && e.target.closest("tr[data-symbol]")) { inspect(e.target.closest("tr[data-symbol]").dataset.symbol); return; }
    const jump = e.target.closest("[data-scroll-to]");
    if (jump) { e.preventDefault(); document.getElementById(jump.dataset.scrollTo)?.scrollIntoView({ behavior: "smooth", block: "start" }); return; }
    const editId = e.target.closest("[data-edit]")?.dataset.edit;
    const deleteId = e.target.closest("[data-delete]")?.dataset.delete;
    const p = state.positions.find((x) => String(x.id) === (editId || deleteId));
    if (!p) return;
    if (editId) openPositionDialog(p);
    if (deleteId) deletePosition(p);
  });
}
