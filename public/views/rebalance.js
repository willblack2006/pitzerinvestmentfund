// Portfolio management (E2): #/rebalance (targets, drift, suggested trades), /calendar, /whatif, /liquidity.
// Server: routes/rebalance.js. Nothing here records a trade: "Record" opens the Transactions form,
// which runs the pre-trade gate.
import { esc, api, fmtUSD, can, toast, pageHead, subTabs, errorState, bindRetry, skeleton, emptyState, lockedHint } from "../shared.js";
import { PORTFOLIO_TABS } from "./portfolioTabs.js";
import { explainBtn, wireExplain } from "../ui/explain.js";

export const title = "Rebalance";

const MINUS = "−";
const pct = (n, d = 1) => (Number.isFinite(n) ? `${n < 0 ? MINUS : ""}${Math.abs(n).toFixed(d)}%` : "—");
const pts = (n, d = 1) => (Number.isFinite(n) ? `${n < 0 ? MINUS : n > 0 ? "+" : ""}${Math.abs(n).toFixed(d)} pts` : "—");
const shares = (n) => (Number.isFinite(n) ? Number(n).toLocaleString("en-US", { maximumFractionDigits: 4 }) : "—");
const num = (n) => (Number.isFinite(n) ? Number(n).toLocaleString("en-US", { maximumFractionDigits: 0 }) : "—");
const day = (iso) => (iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }) : "—");
const PANELS = [["", "Targets & rebalance"], ["calendar", "Cash & drift calendar"], ["whatif", "What-if"], ["liquidity", "Liquidity"]];

function head(panel, desc) {
  const label = PANELS.find(([k]) => k === panel)?.[1] || "Rebalance";
  return `${subTabs(PORTFOLIO_TABS, "#/allocation")}
    ${pageHead(label, desc)}`;
}

export async function mount(container, params = {}) {
  wireExplain();
  const panel = PANELS.some(([k]) => k === (params.panel || "")) ? params.panel || "" : "";
  const render = { "": drift, calendar, whatif, liquidity }[panel];
  container.innerHTML = head(panel, "") + skeleton("rows", { label: "Loading" });
  try { await render(container, panel); }
  catch (err) {
    container.innerHTML = head(panel, "") + errorState({ title: "Couldn't load this.", detail: err.message, retryId: "page" });
    bindRetry(container, "page", () => mount(container, params));
  }
}

// ---- Targets, drift, suggested trades ----
async function drift(container, panel) {
  const d = await api("/api/portfolio/rebalance");
  const admin = can("admin"), trader = can("trade");
  const rowsHtml = d.rows.map((r) => {
    const over = Number.isFinite(r.driftPts) && Math.abs(r.driftPts) >= d.minDriftPts;
    return `<tr>
      <th scope="row" class="left">${r.isCash ? "Cash" : `<a class="symbol-cell" href="#/research/${encodeURIComponent(r.symbol)}">${esc(r.symbol)}</a>`}${r.notHeld ? ` <span class="muted small">(not held)</span>` : ""}</th>
      <td class="num">${fmtUSD(r.value, 0)}</td><td class="num">${pct(r.weightPct)}</td>
      <td class="num">${admin ? `<input class="pm-target" data-sym="${esc(r.symbol)}" type="number" min="0" max="100" step="0.1" value="${r.targetPct ?? ""}" aria-label="Target percent for ${esc(r.symbol)}" placeholder="none" style="width:5.5rem">` : r.targetPct === null ? `<span class="muted">not set</span>` : pct(r.targetPct)}</td>
      <td class="num ${over ? "pm-over" : ""}">${r.driftPts === null ? "—" : pts(r.driftPts)}</td></tr>`;
  }).join("");
  container.innerHTML = head(panel, "Admins set a target share of NAV (cash included) for each holding. Drift is current weight minus target; the suggested trades are whole shares and are never placed automatically.") + `
    <p class="muted small">Source: stored positions valued by the fund's shared metrics${d.asOf ? `, prices as of ${esc(String(d.asOf).slice(0, 16).replace("T", " "))}` : ""}. NAV ${fmtUSD(d.nav, 0)} ${explainBtn("weight", [["NAV (incl. cash)", fmtUSD(d.nav, 0)], ["Cash", fmtUSD(d.cash, 0)]])}</p>
    <section class="panel" aria-labelledby="drift-h"><div class="panel-head"><h3 id="drift-h">Current vs target ${explainBtn("drift")}</h3>
      <span class="muted small">Targets total ${pct(d.targetTotalPct)}${d.hasTargets ? `, ${pct(d.unallocatedPct)} unallocated` : ""}</span></div>
      ${d.hasTargets ? "" : `<p class="muted">No targets yet.${admin ? " Enter a percent beside each holding (and Cash if you want a cash target), then save." : " An admin sets them."}</p>`}
      <div class="table-scroll"><table class="mini-table"><caption class="sr-only">Current weight, target weight and drift per holding</caption>
        <thead><tr><th scope="col" class="left">Holding</th><th scope="col" class="num">Value</th><th scope="col" class="num">Weight</th><th scope="col" class="num">Target</th><th scope="col" class="num">Drift</th></tr></thead>
        <tbody>${rowsHtml}</tbody></table></div>
      ${admin ? `<div class="pm-form"><label>Add a ticker target<input id="pmNewSym" placeholder="e.g. AAPL" maxlength="10"></label><label>Target %<input id="pmNewPct" type="number" min="0" max="100" step="0.1"></label>
        <button class="btn btn-primary" id="pmSave">Save targets</button></div><p class="muted small">Leave a box empty to have no target for that name. Targets can't total more than 100%.</p>` : lockedHint("Only admins can set targets.", "admin")}
    </section>
    <section class="panel" aria-labelledby="sug-h"><div class="panel-head"><h3 id="sug-h">Suggested rebalance</h3><span class="muted small">Whole shares, drift of ${d.minDriftPts} points or more, cash kept above ${pct(d.reservePct)}</span></div>
      ${!d.hasTargets ? `<p class="muted">Set targets to see suggested trades.</p>` : !d.suggestions.length ? `<p class="muted">No trades suggested: every target is within tolerance or can't be traded (see below).</p>` : `
      <div class="table-scroll"><table class="mini-table"><caption class="sr-only">Suggested trades</caption>
        <thead><tr><th scope="col" class="left">Trade</th><th scope="col" class="num">Shares</th><th scope="col" class="num">Price</th><th scope="col" class="num">Amount</th><th scope="col" class="num">Weight</th><th scope="col" class="left">Pre-trade gate</th><th scope="col"></th></tr></thead>
        <tbody>${d.suggestions.map((t) => `<tr><th scope="row" class="left"><span class="badge ${t.side === "buy" ? "badge-owned" : "badge-warn"}">${t.side}</span> ${esc(t.symbol)}</th>
          <td class="num">${shares(t.shares)}${t.limited ? ` <span class="muted small" title="${t.limited === "cash" ? "Limited by available cash" : "Limited by shares held"}">(limited)</span>` : ""}</td><td class="num">${fmtUSD(t.price)}</td><td class="num">${fmtUSD(t.amount)}</td>
          <td class="num">${pct(t.weightBeforePct)} → ${pct(t.weightAfterPct)} <span class="muted small">(target ${pct(t.targetPct)})</span></td>
          <td class="left small">${!t.gate ? "—" : t.gate.blocked === false ? "Clear" : `<span class="pm-over">${t.gate.blocked ? "Would be stopped" : "Unknown"}</span>: ${esc((t.gate.reasons || []).join(" "))}`}</td>
          <td>${trader ? `<a class="btn btn-ghost btn-sm" href="#/transactions?type=${t.side}&symbol=${encodeURIComponent(t.symbol)}&shares=${t.shares}&price=${t.price}">Record…</a>` : ""}</td></tr>`).join("")}</tbody></table></div>
      <p class="muted small">Cash after these trades: ${fmtUSD(d.cashAfter, 0)} (${pct(d.cashAfterPct)}). "Record…" opens the transaction form; it still runs the pre-trade gate.</p>`}
      ${d.skipped.length ? `<details><summary class="small">${d.skipped.length} not suggested</summary><ul class="small">${d.skipped.map((s) => `<li>${esc(s.symbol)}: ${esc(s.reason)}</li>`).join("")}</ul></details>` : ""}
      ${d.unsetCount ? `<p class="muted small">${d.unsetCount} holding${d.unsetCount === 1 ? " has" : "s have"} no target and ${d.unsetCount === 1 ? "is" : "are"} left alone.</p>` : ""}
      ${d.notes.map((n) => `<p class="muted small">${esc(n)}</p>`).join("")}
    </section>`;
  const save = container.querySelector("#pmSave");
  save?.addEventListener("click", async () => {
    const targets = {};
    container.querySelectorAll(".pm-target").forEach((i) => { targets[i.dataset.sym] = i.value === "" ? null : Number(i.value); });
    const sym = container.querySelector("#pmNewSym").value.trim().toUpperCase(), p = container.querySelector("#pmNewPct").value;
    if (sym && p !== "") targets[sym] = Number(p);
    save.disabled = true;
    try { await api("/api/portfolio/targets", { method: "PUT", body: { targets } }); toast("Targets saved.", { type: "success" }); await mount(container, { panel }); }
    catch (e) { toast(e.message, { type: "error" }); save.disabled = false; }
  });
}

// ---- Cash / dividend / drift calendar ----
async function calendar(container, panel) {
  const d = await api("/api/portfolio/drift-calendar");
  container.innerHTML = head(panel, "Expected dividends, the cash they add, and the dates the drift from your targets would reach the threshold. Prices are held at today's values; only dividends are projected.") + `
    <p class="muted small">Window ${esc(day(d.start))} to ${esc(day(d.end))}, drift threshold ${d.thresholdPts} points. ${d.dividendSources.length ? `Dividends from: ${esc(d.dividendSources.join("; "))}.` : "No expected dividends found."} ${d.dividendNote ? esc(d.dividendNote) : ""} <a href="#/calendar">Full market calendar</a></p>
    <section class="panel"><h3>Cash projection</h3>
      ${d.eventCount ? `<div class="table-scroll"><table class="mini-table"><caption class="sr-only">Projected cash by date</caption><thead><tr><th scope="col" class="left">Date</th><th scope="col" class="left">Expected</th><th scope="col" class="num">Cash after</th><th scope="col" class="num">Cash %</th><th scope="col" class="left">Drift over threshold</th></tr></thead>
        <tbody>${d.days.map((x) => `<tr><th scope="row" class="left">${esc(x.date === d.start ? "Today" : day(x.date))}</th>
          <td class="left small">${x.events.map((e) => `${esc(e.symbol)} ${fmtUSD(e.amount)} <span class="muted">(${esc(e.dateKind)})</span>`).join("<br>") || "—"}</td>
          <td class="num">${fmtUSD(x.cash, 0)}</td><td class="num">${pct(x.cashPct)}</td>
          <td class="left small">${!d.hasTargets ? `<span class="muted">no targets</span>` : x.over.length ? x.over.map((o) => `<span class="${x.newlyOver.some((n) => n.symbol === o.symbol) ? "pm-over" : ""}">${esc(o.symbol)} ${pts(o.driftPts)}</span>`).join(", ") : "none"}</td></tr>`).join("")}</tbody></table></div>
        <p class="muted small">Total expected in the window: ${fmtUSD(d.totalExpected)}. Red marks a name that first crosses the threshold on that date.</p>` : `<p class="muted">No expected dividends in the next ${d.horizonDays} days from the data in the app. Cash stays at ${fmtUSD(d.days[0].cash, 0)}.</p>`}
    </section>
    <section class="panel"><h3>Price moves that would cross the threshold</h3>
      ${!d.hasTargets ? `<p class="muted">Set targets on the Targets tab first.</p>` : `<div class="table-scroll"><table class="mini-table"><thead><tr><th scope="col" class="left">Holding</th><th scope="col" class="num">Price</th><th scope="col" class="num">Overweight at</th><th scope="col" class="num">Underweight at</th></tr></thead>
        <tbody>${d.tripPrices.map((t) => `<tr><th scope="row" class="left">${esc(t.symbol)}</th><td class="num">${fmtUSD(t.price)}</td><td class="num">${t.upPrice ? `${fmtUSD(t.upPrice)} (${pct(t.upMovePct)})` : "—"}</td><td class="num">${t.downPrice ? `${fmtUSD(t.downPrice)} (${pct(t.downMovePct)})` : "—"}</td></tr>`).join("")}</tbody></table></div>`}
      <p class="muted small">Price at which that holding alone would drift by the threshold, other prices unchanged. Prices are not forecast, so these are levels, not dates.</p>
    </section>
    ${d.notes.map((n) => `<p class="muted small">${esc(n)}</p>`).join("")}`;
}

// ---- Liquidity watch ----
async function liquidity(container, panel) {
  const d = await api("/api/portfolio/liquidity");
  const label = { ok: "OK", watch: "Watch", illiquid: "Illiquid", no_data: "No volume data" };
  container.innerHTML = head(panel, `How long each position would take to sell if the fund sold ${Math.round(d.participation * 100)}% of a day's average volume. Watch is over ${d.watchDays} day, illiquid over ${d.illiquidDays} days.`) + `
    <p class="muted small">Source: ${esc(d.source)}${d.asOf ? `, as of ${esc(String(d.asOf).slice(0, 10))}` : ""}. ${d.missing ? `${d.missing} holding${d.missing === 1 ? " has" : "s have"} no volume data and ${d.missing === 1 ? "is" : "are"} not assessed.` : ""} ${d.flagged ? `${d.flagged} flagged.` : "Nothing flagged."} ${d.fundDaysToLiquidate != null ? `Whole fund: about ${d.fundDaysToLiquidate.toFixed(1)} days.` : ""}</p>
    ${!d.rows.length ? emptyState({ title: "No holdings", body: "Nothing to assess." }) : `<div class="table-scroll"><table class="mini-table"><caption class="sr-only">Days to liquidate per holding</caption>
      <thead><tr><th scope="col" class="left">Holding</th><th scope="col" class="num">Shares</th><th scope="col" class="num">Avg daily volume</th><th scope="col" class="num">% of avg volume</th><th scope="col" class="num">Days to sell ${explainBtn("daysToLiquidate", [["Participation", `${Math.round(d.participation * 100)}% of volume`]])}</th><th scope="col" class="left">Status</th></tr></thead>
      <tbody>${d.rows.map((r) => `<tr><th scope="row" class="left"><a class="symbol-cell" href="#/research/${encodeURIComponent(r.symbol)}">${esc(r.symbol)}</a></th><td class="num">${shares(r.shares)}</td><td class="num">${r.avgVolume ? num(r.avgVolume) : "—"}</td>
        <td class="num">${r.pctOfAvgVolume == null ? "—" : pct(r.pctOfAvgVolume, 2)}</td><td class="num">${r.daysToLiquidate == null ? "—" : r.daysToLiquidate.toFixed(2)}</td>
        <td class="left"><span class="badge ${r.status === "illiquid" ? "badge-warn" : r.status === "watch" ? "badge-watch" : ""}">${label[r.status]}</span></td></tr>`).join("")}</tbody></table></div>`}`;
}

// ---- What-if sandbox ----
const lines = [{ symbol: "", side: "buy", shares: "", price: "" }];
async function whatif(container, panel) {
  const draw = (res, err) => {
    container.innerHTML = head(panel, "Try hypothetical buys and sells. They are applied in memory to today's fund to show new weights, sector weights, the position-cap check (share classes of one company combined) and policy breaches. Nothing is saved to the ledger.") + `
      <section class="panel"><form id="wiForm"><div id="wiLines">${lines.map((l, i) => `<div class="pm-form" data-i="${i}">
        <label>Ticker<input name="symbol" value="${esc(l.symbol)}" maxlength="10" required></label>
        <label>Side<select name="side"><option value="buy"${l.side === "buy" ? " selected" : ""}>Buy</option><option value="sell"${l.side === "sell" ? " selected" : ""}>Sell</option></select></label>
        <label>Shares<input name="shares" type="number" min="0" step="any" value="${esc(l.shares)}" required></label>
        <label>Price (optional)<input name="price" type="number" min="0" step="any" value="${esc(l.price)}" placeholder="latest"></label>
        ${lines.length > 1 ? `<button type="button" class="btn btn-ghost btn-sm" data-rm="${i}">Remove</button>` : ""}</div>`).join("")}</div>
        <button type="button" class="btn btn-ghost" id="wiAdd">Add another trade</button> <button class="btn btn-primary" type="submit">Show effect</button></form>
        ${err ? `<p class="pm-over" role="alert">${esc(err)}</p>` : ""}</section>${res ? result(res) : ""}`;
    const read = () => { container.querySelectorAll("#wiLines .pm-form").forEach((row, i) => { for (const f of ["symbol", "side", "shares", "price"]) lines[i][f] = row.querySelector(`[name=${f}]`).value; }); };
    container.querySelector("#wiAdd").onclick = () => { read(); lines.push({ symbol: "", side: "buy", shares: "", price: "" }); draw(res, err); };
    container.querySelectorAll("[data-rm]").forEach((b) => { b.onclick = () => { read(); lines.splice(Number(b.dataset.rm), 1); draw(res, err); }; });
    container.querySelector("#wiForm").onsubmit = async (e) => {
      e.preventDefault(); read();
      try { const r = await api("/api/portfolio/whatif", { method: "POST", body: { trades: lines.map((l) => ({ symbol: l.symbol, side: l.side, shares: Number(l.shares), price: l.price === "" ? null : Number(l.price) })) } }); draw(r, null); }
      catch (x) { draw(null, x.message); }
    };
  };
  draw(null, null);
}

function result(r) {
  const chg = (a, b) => (Math.abs(b - a) < 0.05 ? "" : ` <span class="muted small">(${pts(b - a)})</span>`);
  return `
    ${r.errors.length ? `<section class="panel"><h3>Not applied</h3><ul>${r.errors.map((e) => `<li class="pm-over">Trade ${e.index + 1}${e.symbol ? ` (${esc(e.symbol)})` : ""}: ${esc(e.error)}</li>`).join("")}</ul></section>` : ""}
    <p class="muted small">Hypothetical: nothing was saved. ${r.applied.length} trade${r.applied.length === 1 ? "" : "s"} applied. Cash ${fmtUSD(r.cash.before, 0)} → ${fmtUSD(r.cash.after, 0)}.${Math.abs(r.tradeVsMarket || 0) >= 0.5 ? ` Trade vs market: ${fmtUSD(r.tradeVsMarket, 0)} (your prices differ from the latest; weights value shares at the latest price).` : ""}</p>
    <section class="panel"><h3>Policy ${r.breaches.length ? `<span class="badge badge-warn">${r.breaches.length} breach${r.breaches.length === 1 ? "" : "es"}</span>` : ""}</h3>
      ${r.breaches.length ? `<ul>${r.breaches.map((b) => `<li class="${b.isNew ? "pm-over" : ""}"><strong>${esc(b.rule)}${b.isNew ? " (new)" : " (already)"}:</strong> ${esc(b.detail)}</li>`).join("")}</ul>` : `<p>Within every limit that is set.</p>`}</section>
    <section class="panel"><h3>Position cap ${explainBtn("capExposure")}</h3><p class="muted small">Limit ${r.limits.maxPositionPct == null ? "not set" : `${r.limits.maxPositionPct}%`}. Share classes of one company count together.</p>
      <table class="mini-table"><thead><tr><th scope="col" class="left">Exposure</th><th scope="col" class="num">Before</th><th scope="col" class="num">After</th></tr></thead><tbody>${r.capExposures.slice(0, 12).map((c) => `<tr><th scope="row" class="left">${esc(c.label)}</th><td class="num">${pct(c.before)}</td><td class="num ${c.over ? "pm-over" : ""}">${pct(c.weight)}${chg(c.before, c.weight)}</td></tr>`).join("")}</tbody></table></section>
    <section class="panel"><h3>Weights ${explainBtn("weight")}</h3><div class="table-scroll"><table class="mini-table"><thead><tr><th scope="col" class="left">Holding</th><th scope="col" class="num">Shares</th><th scope="col" class="num">Weight before</th><th scope="col" class="num">Weight after</th></tr></thead>
      <tbody>${r.holdings.map((h) => `<tr><th scope="row" class="left">${esc(h.symbol)}</th><td class="num">${h.isCash ? "" : `${shares(h.sharesBefore)} → ${shares(h.sharesAfter)}`}</td><td class="num">${pct(h.weightBefore)}</td><td class="num">${pct(h.weightAfter)}${chg(h.weightBefore, h.weightAfter)}</td></tr>`).join("")}</tbody></table></div></section>
    <section class="panel"><h3>Sectors</h3><p class="muted small">Limit ${r.limits.maxSectorPct == null ? "not set" : `${r.limits.maxSectorPct}%`}. "Unclassified" is not checked.</p><table class="mini-table"><thead><tr><th scope="col" class="left">Sector</th><th scope="col" class="num">Before</th><th scope="col" class="num">After</th></tr></thead>
      <tbody>${r.sectors.map((s) => `<tr><th scope="row" class="left">${esc(s.sector)}</th><td class="num">${pct(s.weightBefore)}</td><td class="num">${pct(s.weightAfter)}${chg(s.weightBefore, s.weightAfter)}</td></tr>`).join("")}</tbody></table></section>`;
}
