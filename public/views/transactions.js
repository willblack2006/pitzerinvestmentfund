import { bindSwipeRows } from "../ui/swipeRows.js";
import { tableToolsHtml, bindTableTools, visibleColumns, copyLinkHtml, bindCopyLink, getView, setView } from "../ui/table.js";
import { el, esc, api, fmtUSD, can, currentMember, toast, lockedHint, pageHead, subTabs, invalidateContext, signed, errorState, bindRetry, skeleton, emptyState, icon, guardSubmit, newIdemKey } from "../shared.js";
import { PORTFOLIO_TABS } from "./portfolioTabs.js";
import { mountTransactionsViz } from "./transactionsViz.js";

export const title = "Transactions";

const TYPES = {
  buy: "Buy", sell: "Sell", dividend: "Dividend", deposit: "Deposit", withdrawal: "Withdrawal", fee: "Fee",
};

const err = (n) => `<span class="field-error" id="err-${n}" role="alert"></span>`;
function formFields(type, pre = {}) {
  const trade = type === "buy" || type === "sell";
  const v = (k) => (pre[k] !== undefined && pre[k] !== null ? ` value="${esc(String(pre[k]))}"` : "");
  return `
    ${trade || type === "dividend" ? `<label>Ticker <input name="symbol" data-ticker required maxlength="10" autocapitalize="characters" aria-describedby="err-symbol"${v("symbol")} />${err("symbol")}</label>` : ""}
    ${trade ? `<label>Shares <input name="shares" type="number" step="any" min="0.0001" required inputmode="decimal" aria-describedby="err-shares"${v("shares")} />${err("shares")}</label>
      <label>Price per share ($) <input name="price" type="number" step="any" min="0.0001" required inputmode="decimal" aria-describedby="err-price"${v("price")} />${err("price")}</label>
      <label>Commission / fees ($) <input name="amount" type="number" step="any" min="0" value="0" inputmode="decimal" aria-describedby="hint-fees" /><span class="field-hint" id="hint-fees">Added to a buy's cost basis</span></label>
      <label>Linked pitch <select name="pitchId" id="pitchPick" aria-describedby="hint-pitch"><option value="">No pitch</option></select><span class="field-hint" id="hint-pitch">Approved or executed pitches for this ticker</span></label>
      <div id="execHint" class="field-block small muted"></div>`
      : `<label>Amount ($) <input name="amount" type="number" step="any" min="0.01" required inputmode="decimal" aria-describedby="err-amount" />${err("amount")}</label>`}
  `;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const todayEt = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const fmtSh = (n) => Number(n).toLocaleString("en-US", { maximumFractionDigits: 4 });

// Reads the form into an API body (numbers as numbers).
function readForm(form) {
  const body = Object.fromEntries(new FormData(form).entries());
  for (const k of ["shares", "price", "amount"]) if (body[k] !== undefined) body[k] = body[k] === "" ? NaN : Number(body[k]);
  if (body.symbol) body.symbol = body.symbol.trim().toUpperCase();
  if (body.pitchId === "" || body.pitchId === undefined) delete body.pitchId; else body.pitchId = Number(body.pitchId);
  return body;
}

// Client-side mirror of the server rules (lib/tradeRules.js); the server stays the authority.
// Returns { field: message }.
function localErrors(b) {
  const e = {};
  const trade = b.type === "buy" || b.type === "sell";
  if ((trade || b.type === "dividend") && !/^[A-Z0-9.\-]{1,10}$/.test(b.symbol || "")) e.symbol = "Enter a ticker like AAPL or BRK.B.";
  if (trade) {
    if (!(b.shares > 0)) e.shares = "Shares must be greater than 0.";
    if (!(b.price > 0)) e.price = "Price must be greater than 0.";
  } else if (!(b.amount > 0)) e.amount = "Amount must be greater than 0.";
  if (b.date && b.date > todayEt()) e.date = "The date is in the future.";
  return e;
}

function showErrors(form, errors) {
  form.querySelectorAll(".field-error").forEach((n) => (n.textContent = ""));
  form.querySelectorAll("[aria-invalid]").forEach((n) => n.removeAttribute("aria-invalid"));
  for (const [k, m] of Object.entries(errors)) {
    const input = form.elements[k];
    if (input) input.setAttribute("aria-invalid", "true");
    const slot = form.querySelector(`#err-${k}`);
    if (slot) slot.textContent = m;
  }
  const first = form.querySelector("[aria-invalid]");
  if (first) first.focus();
}

// "Cash $33,239 → $31,100 · GOOGL 80 → 90 sh · 15.9% of fund (limit 15%)"
export function previewHtml(p) {
  const parts = [`Cash ${fmtUSD(p.cash.before, 0)} → ${fmtUSD(p.cash.after, 0)}`];
  if (p.shares) parts.push(`${esc(p.symbol)} ${fmtSh(p.shares.before)} → ${fmtSh(p.shares.after)} sh`);
  if (p.weight) parts.push(`${p.weight.after.toFixed(1)}% of fund${p.weight.limit != null ? ` (limit ${p.weight.limit}%)` : ""}`);
  if (p.sector && p.sector.name !== "Unclassified") parts.push(`${esc(p.sector.name)} ${p.sector.after.toFixed(1)}%${p.sector.limit != null ? ` (limit ${p.sector.limit}%)` : ""}`);
  if (p.cashPct.min != null) parts.push(`cash ${p.cashPct.after.toFixed(1)}% (min ${p.cashPct.min}%)`);
  const issues = p.gate?.reasons || [];
  return `<span>${parts.join(" · ")}</span>${issues.length ? `<ul class="tx-issues">${issues.map((r) => `<li>${icon("alert", { size: 14 })} ${esc(r.text)}</li>`).join("")}</ul>` : p.pitch && !p.pitch.missing ? `<span class="muted"> · Pitch #${p.pitch.id} ${esc(p.pitch.status)}</span>` : ""}`;
}

let prevTimer = null, prevSeq = 0;
function refreshPreview(form) {
  const box = el("txPreview");
  if (!box) return;
  const body = readForm(form);
  clearTimeout(prevTimer);
  if (Object.keys(localErrors(body)).length) { box.textContent = ""; return; }
  prevTimer = setTimeout(async () => {
    const seq = ++prevSeq;
    try {
      const p = await api("/api/transactions/preview", { method: "POST", body: JSON.stringify(body) });
      if (seq === prevSeq && el("txPreview")) box.innerHTML = previewHtml(p);
    } catch (e) {
      if (seq === prevSeq && el("txPreview")) box.innerHTML = `<span class="tx-bad">${esc(e.message)}</span>`;
    }
  }, 300);
}

// The pre-trade gate warning. Resolves with an override reason (admins), "" (cancel) .
function gateDialog(container, err) {
  return new Promise((resolve) => {
    const admin = !!currentMember()?.isAdmin;
    const d = document.createElement("dialog");
    d.setAttribute("aria-labelledby", "gateTitle");
    d.innerHTML = `<form method="dialog" class="gate-form">
      <h2 id="gateTitle">Pre-trade check</h2>
      <ul class="tx-issues">${(err.reasons || []).map((r) => `<li>${icon("alert", { size: 14 })} ${esc(r.text)}</li>`).join("")}</ul>
      ${admin ? `<label>Override reason (recorded in the activity log)<textarea name="reason" rows="2" maxlength="500" required placeholder="e.g. Executed at Schwab before the vote was logged"></textarea></label>
        <p class="field-error" id="gateErr" role="alert"></p>`
        : `<p class="muted small">Only an admin can record this anyway. Get the pitch approved or bring the trade within policy first.</p>`}
      <div class="dialog-actions"><button type="button" class="btn" data-cancel>${admin ? "Cancel" : "Close"}</button>${admin ? `<button type="submit" class="btn btn-danger-solid">Record anyway</button>` : ""}</div>
    </form>`;
    container.append(d);
    let result = "";
    d.addEventListener("close", () => { d.remove(); resolve(result); });
    d.querySelector("[data-cancel]").addEventListener("click", () => d.close());
    d.querySelector("form").addEventListener("submit", (e) => {
      e.preventDefault();
      const r = d.querySelector("textarea").value.trim();
      if (r.length < 3) { d.querySelector("#gateErr").textContent = "Enter a reason."; return; }
      result = r;
      d.close();
    });
    d.showModal();
    (d.querySelector("textarea") || d.querySelector("[data-cancel]")).focus();
  });
}

// POST with the gate flow: a 409 gate_blocked asks (admins can override with a reason) and retries.
async function postWithGate(container, path, body, idempotencyKey) {
  try {
    return await api(path, { method: "POST", body: JSON.stringify(body), idempotencyKey });
  } catch (e) {
    if (e.code !== "gate_blocked" && e.payload?.code !== "gate_blocked") throw e;
    const reason = await gateDialog(container, e.payload || e);
    if (!reason) return null;
    return api(path, { method: "POST", body: JSON.stringify({ ...body, override: { reason } }), idempotencyKey });
  }
}

// Fills the "Linked pitch" list for the ticker and side: newest first, pre-selected when exactly one pitch fits.
let pitchTimer = null, pitchSeq = 0;
function refreshPitchPick(form) {
  const sel = el("pitchPick");
  if (!sel) return;
  clearTimeout(pitchTimer);
  pitchTimer = setTimeout(async () => {
    const sym = (form.elements.symbol?.value || "").trim().toUpperCase(), type = form.elements.type.value;
    const seq = ++pitchSeq;
    if (!sym) { sel.innerHTML = `<option value="">No pitch</option>`; return; }
    try {
      const r = await api(`/api/pitches/candidates/${encodeURIComponent(sym)}?type=${type === "sell" ? "sell" : "buy"}`);
      if (seq !== pitchSeq || !el("pitchPick")) return;
      const keep = sel.value;
      sel.innerHTML = `<option value="">${r.candidates.length ? "Don't link a pitch" : "No approved pitch"}</option>` + r.candidates.map((p) =>
        `<option value="${p.id}">#${p.id} ${esc(p.direction)} ${esc(p.status)}, ${esc(String(p.createdAt).slice(0, 10))}${p.title ? `: ${esc(p.title.slice(0, 50))}` : ""}</option>`).join("");
      const want = keep && r.candidates.some((p) => String(p.id) === keep) ? keep : r.defaultId ? String(r.defaultId) : "";
      sel.value = want;
    } catch { /* leave the list as it was */ }
  }, 250);
}

let execTimer = null;
function refreshExecHint(form) {
  const hint = el("execHint");
  if (!hint) return;
  const symbol = form.symbol?.value?.trim().toUpperCase();
  const shares = form.shares?.value;
  const direction = form.type.value;
  if (!symbol || !["buy", "sell"].includes(direction)) { hint.innerHTML = ""; return; }
  clearTimeout(execTimer);
  execTimer = setTimeout(async () => {
    hint.textContent = "Checking spread and volume…";
    try {
      const r = await api(`/api/execution/${encodeURIComponent(symbol)}?direction=${direction}${shares ? `&shares=${encodeURIComponent(shares)}` : ""}`);
      if (!el("execHint")) return;
      if (r.error || r.mid === null) { hint.innerHTML = ""; return; }
      hint.innerHTML = `Bid/ask ${fmtUSD(r.bid)} / ${fmtUSD(r.ask)}${r.suggestedLimitPrice ? ` · suggested limit ${fmtUSD(r.suggestedLimitPrice)}` : ""}${r.warnings?.length ? `<br>${r.warnings.map((w) => `${icon("alert", { size: 14 })} ${esc(w)}`).join("<br>")}` : ""}`;
    } catch { if (el("execHint")) hint.innerHTML = ""; }
  }, 350);
}

const PRESETS = [["all", "All dates"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["ytd", "This year"], ["1y", "Last 12 months"]];
const presetFrom = (k) => {
  const t = todayEt();
  if (k === "ytd") return `${t.slice(0, 4)}-01-01`;
  const days = { 30: 30, 90: 90, "1y": 365 }[k];
  return days ? new Date(Date.parse(`${t}T12:00:00Z`) - days * 864e5).toISOString().slice(0, 10) : "";
};
const cashOf = (r) => (r.type === "buy" ? -(r.shares * r.price + r.amount) : r.type === "sell" ? r.shares * r.price - r.amount : r.type === "withdrawal" || r.type === "fee" ? -r.amount : r.amount);

// Columns of the ledger table (also what the column chooser and CSV/TSV export use; plain values only).
const TX_COLS = [
  { key: "date", label: "Date", always: true, value: (r) => r.date, cell: (r) => `<td class="left">${esc(r.date)}</td>`, left: true },
  { key: "type", label: "Type", value: (r) => TYPES[r.type], cell: (r) => `<td class="left"><span class="tx-type tx-${esc(r.type)}">${TYPES[r.type]}</span></td>`, left: true },
  { key: "symbol", label: "Ticker", value: (r) => r.symbol, cell: (r) => `<td class="left">${r.symbol ? `<a class="symbol-cell" href="#/research/${encodeURIComponent(r.symbol)}">${esc(r.symbol)}</a>` : ""}</td>`, left: true },
  { key: "shares", label: "Shares", value: (r) => r.shares || null, cell: (r) => `<td>${r.shares ? r.shares.toLocaleString() : ""}</td>` },
  { key: "price", label: "Price", value: (r) => r.price || null, cell: (r) => `<td>${r.price ? fmtUSD(r.price) : ""}</td>` },
  { key: "cash", label: "Cash effect", value: (r) => cashOf(r), cell: (r) => { const c = cashOf(r); return `<td>${signed(c, fmtUSD(c))}</td>`; } },
  { key: "realized", label: "Realized", value: (r) => r.realizedGain, cell: (r) => `<td>${r.realizedGain != null ? signed(r.realizedGain, fmtUSD(r.realizedGain)) : ""}</td>` },
  { key: "note", label: "Note", value: (r) => r.note, cell: (r) => `<td class="left small muted">${esc(r.note)}${r.createdBy ? ` <span>(${esc(r.createdBy)})</span>` : ""}</td>`, left: true },
];

function tableHtml(rows, total, unlocked) {
  if (!rows.length) return total ? `<p class="muted pad-sm">No entries match these filters.</p>` : emptyState({ icon: "briefcase", title: "No transactions yet", body: "Start with a deposit for the fund's current cash, then record trades as they happen. Existing holdings stay as they are.", action: unlocked ? { label: "Record a deposit", id: "txEmptyStart" } : null });
  const cols = visibleColumns("transactions", TX_COLS);
  return `<table class="kit-table card-rows">
    <caption class="sr-only">Transaction ledger, newest first</caption>
    <thead><tr>${cols.map((c) => `<th scope="col"${c.left ? ` class="left"` : ""}>${c.label}</th>`).join("")}
      ${unlocked ? `<th scope="col"><span class="sr-only">Actions</span></th>` : ""}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${cols.map((c) => c.cell(r).replace(/^<td/, `<td data-label="${esc(c.label)}"`)).join("")}
        ${unlocked ? `<td><button class="btn btn-danger btn-sm" data-del="${r.id}" aria-label="Delete ${TYPES[r.type]} ${esc(r.symbol)} on ${esc(r.date)}">Delete</button></td>` : ""}
      </tr>`).join("")}</tbody>
  </table>`;
}

function importHtml() {
  return `<details class="panel page-pad-panel tx-import" id="txImport">
    <summary><h3 id="imp-h">Paste import</h3></summary>
    <p class="muted small">Paste rows from a spreadsheet or a Schwab export: <code>date, type, symbol, shares, price, fees</code> (comma or tab separated; a header row is skipped). Dates as 2026-11-02 or 11/2/2026. For dividends, deposits, withdrawals and fees, put the dollar amount in the price column. Nothing is recorded until you press Record.</p>
    <label class="sr-only" for="impText">Rows to import</label>
    <textarea id="impText" rows="5" spellcheck="false" placeholder="2026-11-02	buy	NVDA	10	182.40	0"></textarea>
    <div class="tx-import-bar"><button type="button" class="btn" id="impPreview">Preview rows</button></div>
    <div id="impOut" aria-live="polite"></div>
  </details>`;
}

function importTable(r) {
  return `<div class="table-scroll"><table class="mini-table">
    <caption class="sr-only">Parsed rows</caption>
    <thead><tr><th scope="col" class="left">Row</th><th scope="col" class="left">Date</th><th scope="col" class="left">Type</th><th scope="col" class="left">Ticker</th><th scope="col">Shares</th><th scope="col">Price</th><th scope="col">Fees</th><th scope="col" class="left">Check</th></tr></thead>
    <tbody>${r.rows.map((x) => {
      const t = x.tx || {};
      const cells = x.raw.split(x.raw.includes("\t") ? "\t" : ",");
      return `<tr class="${x.tx ? "" : "tx-row-bad"}"><td class="left">${x.line}</td>
        <td class="left">${esc(t.date || cells[0] || "")}</td><td class="left">${esc(t.type || cells[1] || "")}</td><td class="left">${esc(t.symbol || cells[2] || "")}</td>
        <td>${t.shares ? fmtSh(t.shares) : ""}</td><td>${t.price ? fmtUSD(t.price) : t.amount && t.type !== "buy" && t.type !== "sell" ? fmtUSD(t.amount) : ""}</td><td>${(t.type === "buy" || t.type === "sell") && t.amount ? fmtUSD(t.amount) : ""}</td>
        <td class="left small">${x.errors.length ? `<span class="tx-bad">${esc(x.errors.join(" "))}</span>` : `<span class="tx-ok">OK</span>`}${(x.warnings || []).map((w) => ` <span class="muted">${esc(w)}</span>`).join("")}</td></tr>`;
    }).join("")}</tbody></table></div>`;
}

export async function mount(container) {
  bindSwipeRows(container);
  container.innerHTML = subTabs(PORTFOLIO_TABS, "#/transactions") + skeleton("rows", { label: "Loading the ledger" });
  const unlocked = can("trade");
  let rows, settings, recon = null;
  try {
    [rows, settings] = await Promise.all([api("/api/transactions"), api("/api/settings")]);
    if (unlocked) recon = await api("/api/transactions/reconcile").catch(() => null);
  } catch (err) {
    container.innerHTML = subTabs(PORTFOLIO_TABS, "#/transactions") + pageHead("Transactions") + errorState({ title: "Couldn't load transactions.", detail: err.message, retryId: "page" });
    bindRetry(container, "page", () => mount(container));
    return;
  }
  const realized = rows.filter((r) => r.type === "sell").reduce((s, r) => s + (r.realizedGain || 0), 0);
  // ?symbol=&type=&shares=&price= (from Holdings, Research, the watchlist) prefill the form.
  const qs = new URLSearchParams(location.hash.split("?")[1] || "");
  const startType = TYPES[qs.get("type")] ? qs.get("type") : "buy";
  const pre = { symbol: (qs.get("symbol") || "").toUpperCase(), price: Number(qs.get("price")) > 0 ? qs.get("price") : "" };
  // Filters live in the URL (ftype, fsym, range, q; "type", "symbol" and "price" already prefill the form).
  const FDEF = { ftype: "", fsym: "", range: "all", q: "" };
  const v0 = getView(FDEF);
  const filt = { type: TYPES[v0.ftype] ? v0.ftype : "", symbol: v0.fsym.toUpperCase(), preset: PRESETS.some(([k]) => k === v0.range) ? v0.range : "all", q: v0.q };
  const reconHtml = recon?.available
    ? recon.matches
      ? `<p class="small muted" id="reconNote">Cash matches the ledger since the balance was last set (${esc(recon.baseline.at.slice(0, 10))}).</p>`
      : `<p class="tx-recon small" id="reconNote" role="note">${icon("alert", { size: 14 })} <strong>Cash doesn't reconcile.</strong> Cash was ${fmtUSD(recon.baseline.cash)} when last set (${esc(recon.baseline.at.slice(0, 10))}); ${recon.entriesSince} ledger ${recon.entriesSince === 1 ? "entry" : "entries"} since move it by ${fmtUSD(recon.ledgerChange)}, so it should be ${fmtUSD(recon.expected)}. Stored cash is ${fmtUSD(recon.stored)} (${signed(recon.difference, fmtUSD(recon.difference))}). Check for a missing deposit, dividend or fee, or a cash edit made outside the ledger.</p>`
    : recon ? `<p class="small muted" id="reconNote">${esc(recon.reason)}</p>` : "";

  container.innerHTML = `
    ${subTabs(PORTFOLIO_TABS, "#/transactions")}
    ${pageHead("Transactions", "The fund's ledger. Recording trades here updates holdings, cost basis and cash automatically, and lets performance exclude deposits and withdrawals.", copyLinkHtml())}
    <section class="summary" aria-label="Ledger summary">
      <div class="stat"><div class="label">Cash balance</div><div class="value">${fmtUSD(settings.cash)}</div></div>
      <div class="stat"><div class="label">Realized gains</div><div class="value">${signed(realized, fmtUSD(realized))}</div><div class="sub">From recorded sells</div></div>
      <div class="stat"><div class="label">Entries</div><div class="value">${rows.length}</div></div>
    </section>
    ${reconHtml}

    ${unlocked ? `
    <section class="panel page-pad-panel" aria-labelledby="new-h">
      <h3 id="new-h">Record a transaction</h3>
      <form id="txForm" class="tx-form" novalidate>
        <label>Type
          <select name="type" id="txType">${Object.entries(TYPES).map(([k, v]) => `<option value="${k}"${k === startType ? " selected" : ""}>${v}</option>`).join("")}</select>
        </label>
        <label>Date <input name="date" type="date" value="${todayEt()}" max="${todayEt()}" required aria-describedby="err-date" /><span class="field-error" id="err-date" role="alert"></span></label>
        <div id="txFields" class="tx-fields">${formFields(startType, pre)}</div>
        <label class="tx-note">Note <input name="note" maxlength="500" placeholder="e.g. Approved pitch #4, Q3 rebalance" /></label>
        <div class="tx-submit"><button class="btn btn-primary">Record</button></div>
      </form>
      <div id="txPreview" class="tx-preview small" role="status" aria-live="polite"></div>
      <p class="muted small">Sells use average cost basis. Buy fees are added to the cost basis. Deleting an entry reverses its effect on holdings and cash, unless later trades in that ticker depend on it. Buys need an approved pitch and must stay inside the fund's limits; an admin can override with a reason.</p>
    </section>
    ${importHtml()}` : `<section class="toolbar">${lockedHint("Sign in to record trades, dividends and cash movements.", "trade")}</section>`}

    <div id="txViz"></div>
    <section class="table-wrap" id="txTableSection">
      <form class="toolbar tx-filters" id="txFilters" role="search" aria-label="Filter the ledger">
        <label class="sr-only" for="fType">Type</label>
        <select id="fType"><option value="">All types</option>${Object.entries(TYPES).map(([k, v]) => `<option value="${k}"${filt.type === k ? " selected" : ""}>${v}</option>`).join("")}</select>
        <label class="sr-only" for="fSym">Ticker</label>
        <input id="fSym" value="${esc(filt.symbol)}" placeholder="Ticker" maxlength="10" autocapitalize="characters" size="8" />
        <label class="sr-only" for="fRange">Dates</label>
        <select id="fRange">${PRESETS.map(([k, v]) => `<option value="${k}"${filt.preset === k ? " selected" : ""}>${v}</option>`).join("")}</select>
        <label class="sr-only" for="fQ">Search notes</label>
        <input id="fQ" type="search" value="${esc(filt.q)}" placeholder="Search notes, people" />
        <span id="fCount" class="muted small" role="status"></span>
        ${tableToolsHtml()}
      </form>
      <div id="txTable"></div>
    </section>`;

  const view = () => {
    const from = presetFrom(filt.preset), q = filt.q.toLowerCase();
    return rows.filter((r) => (!filt.type || r.type === filt.type) && (!filt.symbol || r.symbol.startsWith(filt.symbol)) && (!from || r.date >= from)
      && (!q || `${r.note} ${r.createdBy} ${r.symbol} ${r.type} ${r.date}`.toLowerCase().includes(q)));
  };
  const renderTable = () => {
    const v = view();
    setView({ ftype: filt.type, fsym: filt.symbol, range: filt.preset, q: filt.q }, FDEF);
    el("txTable").innerHTML = tableHtml(v, rows.length, unlocked);
    el("fCount").textContent = v.length === rows.length ? "" : `${v.length} of ${rows.length} entries`;
    el("txEmptyStart")?.addEventListener("click", () => { const t = el("txType"); t.value = "deposit"; t.dispatchEvent(new Event("change")); t.focus(); });
  };
  renderTable();
  bindCopyLink(container);
  bindTableTools(el("txFilters"), { id: "transactions", filename: "pif-transactions", columns: () => TX_COLS, rows: view, onChange: renderTable });
  el("txFilters").addEventListener("submit", (e) => e.preventDefault());
  el("fType").addEventListener("change", (e) => { filt.type = e.target.value; renderTable(); });
  el("fSym").addEventListener("input", (e) => { filt.symbol = e.target.value.trim().toUpperCase(); renderTable(); });
  el("fRange").addEventListener("change", (e) => { filt.preset = e.target.value; renderTable(); });
  el("fQ").addEventListener("input", (e) => { filt.q = e.target.value.trim(); renderTable(); });

  mountTransactionsViz(el("txViz"), el("txTableSection"), rows);
  if (!unlocked) return;

  const form = el("txForm");
  if (pre.symbol) { refreshPreview(form); refreshPitchPick(form); }
  el("txType").addEventListener("change", (e) => { el("txFields").innerHTML = formFields(e.target.value); refreshPitchPick(form); showErrors(form, {}); el("txPreview").textContent = ""; refreshPreview(form); });
  el("txFields").addEventListener("input", (e) => {
    e.target.removeAttribute("aria-invalid");
    const slot = form.querySelector(`#err-${e.target.name}`);
    if (slot) slot.textContent = "";
    if (e.target.name === "symbol" || e.target.name === "shares") refreshExecHint(form);
    if (e.target.name === "symbol") refreshPitchPick(form);
    refreshPreview(form);
  });
  form.elements.date.addEventListener("change", () => refreshPreview(form));
  form.addEventListener("submit", guardSubmit(form, async (key) => {
    const body = readForm(form);
    const errors = localErrors(body);
    if (Object.keys(errors).length) { showErrors(form, errors); return; }
    try {
      const saved = await postWithGate(container, "/api/transactions", body, key);
      if (!saved) return;
      invalidateContext();
      toast(`${TYPES[body.type]} recorded.${saved.pitchExecuted ? ` Pitch #${saved.pitchExecuted} is now marked executed.` : ""}${saved.warning ? ` ${saved.warning}` : ""}`, { type: "success" });
      if (location.hash.includes("?")) history.replaceState(null, "", "#/transactions");
      mount(container);
    } catch (err) {
      if (err.status === 400) {
        const m = /ticker|hold/i.test(err.message) ? "symbol" : /Shares/.test(err.message) ? "shares" : /Price/.test(err.message) ? "price" : /future|YYYY/.test(err.message) ? "date" : /Amount|amount/.test(err.message) ? "amount" : "";
        if (m && form.elements[m]) { showErrors(form, { [m]: err.message }); return; }
      }
      toast(err.message, { type: "error" });
    }
  }));

  // Paste import: preview parses and checks every row; Record sends them all in one database transaction.
  let impText = "";
  el("impPreview").addEventListener("click", async () => {
    impText = el("impText").value;
    const out = el("impOut");
    try {
      const r = await api("/api/transactions/import/preview", { method: "POST", body: JSON.stringify({ text: impText }) });
      out.innerHTML = `${importTable(r)}
        <p class="small">${r.valid} ready${r.invalid ? `, <span class="tx-bad">${r.invalid} with problems</span> (fix them in the box above and preview again)` : ""}.</p>
        <button type="button" class="btn btn-primary" id="impGo" ${r.invalid || !r.valid ? "disabled" : ""}>Record ${r.valid} ${r.valid === 1 ? "trade" : "trades"}</button>`;
      const go = el("impGo");
      go?.addEventListener("click", guardSubmit(go, async (key) => {
        try {
          const done = await postWithGate(container, "/api/transactions/import", { text: impText }, key);
          if (!done) return;
          invalidateContext();
          toast(`${done.count} ${done.count === 1 ? "entry" : "entries"} recorded.`, { type: "success" });
          mount(container);
        } catch (err) { toast(err.message, { type: "error" }); }
      }));
    } catch (err) { out.innerHTML = `<p class="tx-bad">${esc(err.message)}</p>`; }
  });

  // Delete with Undo (no confirm): the server reverses the entry; Undo records it again.
  el("txTable").addEventListener("click", async (e) => {
    const id = e.target.closest("[data-del]")?.dataset.del;
    if (!id) return;
    const r = rows.find((x) => String(x.id) === id);
    try {
      await api(`/api/transactions/${id}`, { method: "DELETE" });
      invalidateContext();
      await mount(container);
      toast(`${TYPES[r.type]} ${r.symbol || ""} on ${r.date} deleted and reversed.`, {
        action: {
          label: "Undo",
          onClick: async () => {
            const { type, date, symbol, shares, price, amount, note, pitchId } = r;
            try {
              // The same entry again; an admin's override covers the gate for a buy that was already cleared.
              await api("/api/transactions", { method: "POST", body: JSON.stringify({ type, date, symbol, shares, price, amount, note, pitchId, override: { reason: "Undo of a deleted entry" } }), idempotencyKey: newIdemKey() });
              invalidateContext();
              toast(`${TYPES[type]} ${symbol || ""} restored.`, { type: "success" });
              if (location.hash.startsWith("#/transactions")) mount(container);
            } catch (err) { toast(`Couldn't restore it: ${err.message}`, { type: "error" }); }
          },
        },
      });
    } catch (err) {
      toast(err.message, { type: "error" });
    }
  });
}
