// Screen history (E3), under Ideas > Screener: #/screen-watch (what changed), /alerts (saved-screen alerts and field
// alerts, with the sentence builder), /heatmap (implied trailing EPS and P/E changes), /backtest (a saved screen on
// past snapshots). Server: routes/screenWatch.js. Every number is from the stored daily history and says how old it is.
import { esc, api, toast, pageHead, subTabs, errorState, bindRetry, skeleton, emptyState, fmtPct, fmtMoneyCompact } from "../shared.js";
import { IDEAS_TABS } from "./screener.js";

export const title = "Screen history";
const PANELS = [["", "What changed"], ["alerts", "Alerts"], ["heatmap", "Earnings revisions"], ["backtest", "Backtest"]];
const sym = (s) => `<a class="symbol-cell" href="#/research/${encodeURIComponent(s)}">${esc(s)}</a>`;
const num = (n, d = 2) => (Number.isFinite(n) ? Number(n).toLocaleString("en-US", { maximumFractionDigits: d }) : "—");
const frac = (n) => (Number.isFinite(n) ? fmtPct(n * 100, 1) : "—");
const fieldVal = (f, v) => (f === "Market cap" || f === "Volume" ? fmtMoneyCompact(v).replace("$", f === "Volume" ? "" : "$") : num(v));

function head(panel, desc) {
  const href = `#/screen-watch${panel ? `/${panel}` : ""}`;
  return `${subTabs(IDEAS_TABS, href)}${pageHead(PANELS.find(([k]) => k === panel)?.[1] || "Screen history", desc)}`;
}

export async function mount(container, params = {}) {
  const panel = PANELS.some(([k]) => k === (params.panel || "")) ? params.panel || "" : "";
  container.innerHTML = head(panel, "") + skeleton("rows", { label: "Loading" });
  try { await { "": changes, alerts, heatmap, backtest }[panel](container, panel); }
  catch (err) {
    container.innerHTML = head(panel, "") + errorState({ title: "Couldn't load this.", detail: err.message, retryId: "page" });
    bindRetry(container, "page", () => mount(container, params));
  }
}

// ---- What changed ----
async function changes(container, panel) {
  const d = await api("/api/data/screen-watch/changes");
  const names = (list) => (list.length ? list.map((e) => `${sym(e.symbol)} <span class="muted small">${esc(e.day)}</span>`).join(", ") : `<span class="muted">none</span>`);
  const screens = d.screens.map((s) => `<tr>
      <th scope="row" class="left">${esc(s.name)}<div class="muted small">${s.trackedSince ? `tracked since ${esc(s.trackedSince)}` : "not tracked yet"}${s.matched != null ? ` · ${s.matched} match` : ""}</div></th>
      <td>${s.note ? `<span class="muted">${esc(s.note)}</span>` : names(s.entered)}</td><td>${s.note ? "" : names(s.exited)}</td>
      <td class="num"><button class="btn btn-ghost btn-sm" data-watch="${s.id}" data-on="${s.watching ? 1 : 0}" aria-pressed="${s.watching}">${s.watching ? "Alerts on" : "Alert me"}</button></td></tr>`).join("");
  const moves = d.holdingMoves.map((m) => `<tr><th scope="row" class="left">${sym(m.symbol)}</th><td>${esc(m.label)}</td><td class="num">${fieldVal(m.label, m.from)} <span class="muted small">${esc(m.fromDay)}</span></td><td class="num">${fieldVal(m.label, m.to)} <span class="muted small">${esc(m.toDay)}</span></td><td class="num">${fmtPct(m.changePct, 1)}</td></tr>`).join("");
  container.innerHTML = head(panel, `Entries and exits for saved screens and the biggest moves in the fund's holdings over the last ${d.days} days. Also posted to the team feed on Friday evenings.`) + `
    <p class="muted small">Source: stored nightly Finviz pull${d.asOf ? `, latest day ${esc(d.asOf)}` : ""}. ${esc(d.coverage)}</p>
    ${d.state === "empty" ? emptyState({ icon: "clock", title: "No stored history yet", body: d.note }) : ""}
    <section class="panel" aria-labelledby="sw-s"><div class="panel-head"><h3 id="sw-s">Saved screens: who entered and who left</h3></div>
      ${d.screens.length ? `<div class="table-scroll"><table class="mini-table"><caption class="sr-only">Entries and exits per saved screen in the last ${d.days} days</caption>
        <thead><tr><th scope="col" class="left">Screen</th><th scope="col">Entered</th><th scope="col">Left</th><th scope="col"><span class="sr-only">Alerts</span></th></tr></thead><tbody>${screens}</tbody></table></div>
        <p class="muted small">A screen's first check records its starting list, so only changes after "tracked since" are shown.</p>`
        : emptyState({ icon: "crosshair", title: "No saved screens", body: "Save a screen on the Screener page and it will be tracked here.", action: { label: "Open the Screener", href: "#/screen" } })}
    </section>
    <section class="panel" aria-labelledby="sw-m"><div class="panel-head"><h3 id="sw-m">Holdings: biggest moves</h3><span class="muted small">${d.holdingsCovered} of ${d.holdingsTotal} holdings have enough history</span></div>
      ${moves ? `<div class="table-scroll"><table class="mini-table"><caption class="sr-only">Biggest field moves in holdings</caption><thead><tr><th scope="col" class="left">Holding</th><th scope="col" class="left">Field</th><th scope="col" class="num">From</th><th scope="col" class="num">To</th><th scope="col" class="num">Change</th></tr></thead><tbody>${moves}</tbody></table></div>`
        : `<p class="muted">No holding has two stored days ${d.days} days apart yet.</p>`}
    </section>`;
  container.querySelectorAll("[data-watch]").forEach((b) => b.addEventListener("click", async () => {
    try { await api(`/api/data/screen-watch/${b.dataset.watch}`, { method: "PUT", body: JSON.stringify({ enabled: b.dataset.on !== "1" }) }); toast(b.dataset.on === "1" ? "Alerts off for this screen." : "You'll get a bell when names enter or leave.", { type: "success" }); await changes(container, panel); }
    catch (e) { toast(e.message, { type: "error" }); }
  }));
}

// ---- Alerts: field-change rules and the sentence builder ----
async function alerts(container, panel) {
  const [a, ch] = await Promise.all([api("/api/data/field-alerts"), api("/api/data/screen-watch/changes")]);
  const opLabel = { above: "is at or above", below: "is at or below", rise_pct: "rises by %", fall_pct: "falls by %", move_pct: "moves by % (either way)" };
  const rules = a.rules.map((r) => `<tr><th scope="row" class="left">${esc(r.text)}${r.note ? `<div class="muted small">${esc(r.note)}</div>` : ""}</th>
    <td class="num">${r.now.current == null ? `<span class="muted">${esc(r.now.reason || "—")}</span>` : `${num(r.now.current)}${r.now.changePct != null ? ` (${fmtPct(r.now.changePct, 1)})` : ""} <span class="muted small">${esc(r.now.asOf || "")}</span>`}</td>
    <td>${r.lastFiredAt ? esc(String(r.lastFiredAt).slice(0, 10)) : "—"}</td>
    <td class="num"><button class="btn btn-ghost btn-sm" data-toggle="${r.id}" data-on="${r.active ? 1 : 0}">${r.active ? "Pause" : "Resume"}</button> <button class="btn btn-ghost btn-sm" data-del="${r.id}">Delete</button></td></tr>`).join("");
  const watching = ch.screens.filter((s) => s.watching);
  container.innerHTML = head(panel, "Get a bell when a stock enters or leaves a saved screen, or when a stored field crosses a level or moves by a percent. Checked after each nightly pull, so alerts arrive once a day at most per rule.") + `
    <section class="panel" aria-labelledby="fa-b"><div class="panel-head"><h3 id="fa-b">Describe an alert in a sentence</h3></div>
      <form id="fa-nl" class="pm-form"><label style="flex:1 1 22rem">Sentence<input id="fa-text" maxlength="300" placeholder="tell me when NVDA P/E falls below 30" autocomplete="off"></label><button class="btn btn-primary" type="submit">Read it</button></form>
      <p class="muted small">Read by the app's own rules, no AI involved. You confirm the result before anything is saved.</p>
      <div id="fa-confirm" aria-live="polite"></div></section>
    <section class="panel" aria-labelledby="fa-l"><div class="panel-head"><h3 id="fa-l">Your field alerts</h3><span class="muted small">${a.rules.length} of ${a.limit}</span></div>
      <details ${a.rules.length ? "" : "open"}><summary>Build one by hand</summary>
        <form id="fa-form" class="pm-form"><label>Ticker<input name="symbol" maxlength="12" required style="width:6rem"></label>
          <label>Field<select name="field">${a.fields.map((f) => `<option value="${f.key}">${esc(f.label)}</option>`).join("")}</select></label>
          <label>Condition<select name="op">${a.ops.map((o) => `<option value="${o}">${esc(opLabel[o])}</option>`).join("")}</select></label>
          <label>Value<input name="value" type="number" step="any" required style="width:7rem"></label>
          <label>Window (days, % moves)<input name="windowDays" type="number" min="1" max="90" value="7" style="width:5rem"></label>
          <button class="btn btn-primary" type="submit">Save alert</button></form></details>
      ${a.rules.length ? `<div class="table-scroll"><table class="mini-table"><caption class="sr-only">Your field alerts</caption><thead><tr><th scope="col" class="left">Alert</th><th scope="col" class="num">Now</th><th scope="col">Last fired</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>${rules}</tbody></table></div>`
        : `<p class="muted">No field alerts yet.</p>`}
      <p class="muted small">${esc(a.note)}</p></section>
    <section class="panel" aria-labelledby="sa-l"><div class="panel-head"><h3 id="sa-l">Saved screens you watch</h3></div>
      ${watching.length ? `<ul>${watching.map((s) => `<li>${esc(s.name)} <button class="btn btn-ghost btn-sm" data-unwatch="${s.id}">Turn off</button></li>`).join("")}</ul>` : `<p class="muted">None. Turn on "Alert me" for a saved screen on <a href="#/screen-watch">What changed</a>.</p>`}</section>`;
  const redo = () => alerts(container, panel);
  const call = async (fn, ok) => { try { await fn(); if (ok) toast(ok, { type: "success" }); await redo(); } catch (e) { toast(e.message, { type: "error" }); } };
  container.querySelector("#fa-form").addEventListener("submit", (ev) => {
    ev.preventDefault(); const f = Object.fromEntries(new FormData(ev.target));
    call(() => api("/api/data/field-alerts", { method: "POST", body: JSON.stringify({ ...f, value: Number(f.value), windowDays: Number(f.windowDays) }) }), "Alert saved.");
  });
  container.querySelector("#fa-nl").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const box = container.querySelector("#fa-confirm");
    try {
      const r = await api("/api/data/field-alerts/parse", { method: "POST", body: JSON.stringify({ text: container.querySelector("#fa-text").value }) });
      if (!r.rule) { box.innerHTML = `<p class="error-state-detail" role="alert">Couldn't read that: ${r.problems.map(esc).join(" ")}</p>`; return; }
      box.innerHTML = `<div class="callout"><p><strong>Read as:</strong> alert me when ${esc(r.readAs)}.</p>${r.assumptions.length ? `<p class="muted small">${r.assumptions.map(esc).join(" ")}</p>` : ""}
        <button class="btn btn-primary" id="fa-save">Looks right, save it</button> <button class="btn btn-ghost" id="fa-no" type="button">Cancel</button></div>`;
      box.querySelector("#fa-no").addEventListener("click", () => { box.innerHTML = ""; });
      box.querySelector("#fa-save").addEventListener("click", () => call(async () => { const s = await api("/api/data/field-alerts", { method: "POST", body: JSON.stringify(r.rule) }); if (s.warning) toast(s.warning); }, "Alert saved."));
    } catch (e) { toast(e.message, { type: "error" }); }
  });
  container.querySelectorAll("[data-toggle]").forEach((b) => b.addEventListener("click", () => call(() => api(`/api/data/field-alerts/${b.dataset.toggle}`, { method: "PATCH", body: JSON.stringify({ active: b.dataset.on !== "1" }) }))));
  container.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => call(() => api(`/api/data/field-alerts/${b.dataset.del}`, { method: "DELETE" }), "Alert deleted.")));
  container.querySelectorAll("[data-unwatch]").forEach((b) => b.addEventListener("click", () => call(() => api(`/api/data/screen-watch/${b.dataset.unwatch}`, { method: "PUT", body: JSON.stringify({ enabled: false }) }))));
}

// ---- Revision heatmap ----
async function heatmap(container, panel) {
  const scope = new URLSearchParams((location.hash.split("?")[1]) || "").get("scope") === "watchlist" ? "watchlist" : "holdings";
  const d = await api(`/api/data/screen-watch/heatmap?scope=${scope}`);
  const cell = (c) => {
    if (!c) return `<td class="num muted" title="Not enough stored history">—</td>`;
    const a = Math.min(Math.abs(c.pct) / 20, 1) * 0.55;
    return `<td class="num" style="background:${c.pct >= 0 ? `rgba(46,160,67,${a})` : `rgba(218,54,51,${a})`}" title="${esc(`${num(c.from, 3)} on ${c.fromDay} to ${num(c.to, 3)}`)}">${fmtPct(c.pct, 1)}</td>`;
  };
  const rows = d.rows.map((r) => `<tr><th scope="row" class="left">${sym(r.symbol)}${r.asOf ? "" : ` <span class="muted small">no history</span>`}</th>${d.windows.map((w) => cell(r.eps[w])).join("")}${d.windows.map((w) => cell(r.pe[w])).join("")}</tr>`).join("");
  container.innerHTML = head(panel, "How implied trailing EPS and P/E changed over 1 week, 1 month and 3 months, from the stored daily history.") + `
    <div class="callout"><p><strong>Not analyst revisions.</strong> ${esc(d.method)}</p><p class="muted small">${esc(d.analystRevisions)}</p></div>
    <div class="seg" role="group" aria-label="Scope"><a class="seg-btn" href="#/screen-watch/heatmap" ${scope === "holdings" ? 'aria-current="page"' : ""}>Holdings</a><a class="seg-btn" href="#/screen-watch/heatmap?scope=watchlist" ${scope === "watchlist" ? 'aria-current="page"' : ""}>Holdings + watchlist</a></div>
    <p class="muted small">Source: stored nightly Finviz pull${d.asOf ? `, latest day ${esc(d.asOf)}` : ""}. Per-day fields stored: ${d.available.map(esc).join(", ")}. Green is up, red is down; the number is always shown.</p>
    ${d.state === "empty" ? emptyState({ icon: "clock", title: "No stored history yet" }) : !d.rows.length ? emptyState({ icon: "briefcase", title: "No holdings to show" }) : `
    <div class="table-scroll"><table class="mini-table"><caption class="sr-only">Change in implied trailing EPS and P/E by window</caption>
      <thead><tr><th scope="col" class="left" rowspan="2">Stock</th><th scope="colgroup" colspan="3">Implied trailing EPS</th><th scope="colgroup" colspan="3">P/E</th></tr>
      <tr>${[1, 2].map(() => d.windows.map((w) => `<th scope="col" class="num">${w === 7 ? "1w" : w === 30 ? "1m" : "3m"}</th>`).join("")).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`}`;
}

// ---- Backtest ----
async function backtest(container, panel) {
  const { views } = await api("/api/data/screen-views");
  container.innerHTML = head(panel, "Run a saved screen's filters on past daily snapshots and see forward returns against all stocks and SPY. Read the limits below before the numbers.") + `
    <div class="callout" id="bt-limits"></div>
    ${views.length ? `<form id="bt-form" class="pm-form"><label>Saved screen<select name="view">${views.map((v) => `<option value="${v.id}">${esc(v.name)}</option>`).join("")}</select></label>
      <label>Hold for<select name="horizon"><option value="5">5 trading days</option><option value="21" selected>21 trading days</option><option value="63">63 trading days</option></select></label>
      <button class="btn btn-primary" type="submit">Run backtest</button></form><div id="bt-out" aria-live="polite"></div>`
      : emptyState({ icon: "crosshair", title: "No saved screens", body: "Save a screen on the Screener page first.", action: { label: "Open the Screener", href: "#/screen" } })}`;
  const out = container.querySelector("#bt-out");
  const limits = (l) => { container.querySelector("#bt-limits").innerHTML = `<p><strong>Limits</strong></p><ul>${l.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`; };
  limits(["History is short and began recently.", "Survivorship: names that left the pull before the exit day are excluded, which flatters results.", "Only price, P/E, market cap, volume and daily change can be re-applied to a past day.", "Price-only, equal-weighted, no costs."]);
  container.querySelector("#bt-form")?.addEventListener("submit", async (ev) => {
    ev.preventDefault(); const f = Object.fromEntries(new FormData(ev.target));
    out.innerHTML = skeleton("rows", { label: "Running" });
    try {
      const r = await api(`/api/data/screen-watch/backtest?view=${encodeURIComponent(f.view)}&horizon=${encodeURIComponent(f.horizon)}`);
      limits(r.caveats);
      const info = `<p class="muted small">Tested filters: ${r.testable?.map(esc).join(", ") || "none"}.${r.ignored?.length ? ` <strong>Ignored (not stored per day): ${r.ignored.map(esc).join(", ")}.</strong>` : ""} ${r.snapshots ?? 0} full daily snapshots${r.firstDay ? ` from ${esc(r.firstDay)} to ${esc(r.lastDay)}` : ""}.</p>`;
      if (r.state !== "ok") { out.innerHTML = `${info}${emptyState({ icon: "clock", title: r.state === "insufficient_history" ? "Not enough history yet" : "Can't run this test", body: r.message })}`; return; }
      const s = r.summary;
      out.innerHTML = `${info}${r.benchNote ? `<p class="muted small">${esc(r.benchNote)}</p>` : ""}
        <p><strong>${esc(r.name)}</strong>: ${s.scoredPeriods} non-overlapping period${s.scoredPeriods === 1 ? "" : "s"} of ${r.horizon} trading days. Average return ${frac(s.avgReturn)} vs all stocks ${frac(s.avgUniverse)}${s.avgBench != null ? ` and SPY ${frac(s.avgBench)}` : ""}; beat all stocks in ${s.beatUniverse} of ${s.scoredPeriods}. ${s.missingExit} matched name${s.missingExit === 1 ? "" : "s"} had no exit price and were excluded.</p>
        <div class="table-scroll"><table class="mini-table"><caption class="sr-only">Forward returns per period</caption><thead><tr><th scope="col" class="left">Period</th><th scope="col" class="num">Matched</th><th scope="col" class="num">Missing exit</th><th scope="col" class="num">Screen</th><th scope="col" class="num">All stocks</th><th scope="col" class="num">SPY</th></tr></thead><tbody>
        ${r.periods.map((p) => `<tr><th scope="row" class="left">${esc(p.from)} to ${esc(p.to)}</th><td class="num">${p.matched}</td><td class="num">${p.missingExit}</td><td class="num">${frac(p.avgReturn)}</td><td class="num">${frac(p.universeReturn)}</td><td class="num">${frac(p.benchReturn)}</td></tr>`).join("")}</tbody></table></div>`;
    } catch (e) { out.innerHTML = errorState({ title: "Couldn't run the backtest.", detail: e.message }); }
  });
}
