// Shared table kit (X7) and view-state-in-the-URL helpers (X6). Pure serialization lives in tableData.js.
// Sticky header and sort arrows come from style.css + shared.js sortHeader (aria-sort); this adds the toolbar:
// a column chooser saved per table, "CSV" and "Copy as TSV" of the rows on screen, and "Copy link to this view".
import { esc, getPref, setPref, toast } from "../shared.js";
import { openPopover } from "./popover.js";
import { toCsv, toTsv, tableMatrix, readViewState, writeViewState, hashParts } from "./tableData.js";

export { toCsv, toTsv, tableMatrix, readViewState, writeViewState };

// ---- Column chooser: columns [{ key, label, always? }]; hidden keys are saved per table id under the "tableCols" pref ----
const hiddenOf = (id) => { const v = getPref("tableCols", {}); return new Set(Array.isArray(v?.[id]) ? v[id] : []); };
export function visibleColumns(id, columns) {
  const hid = hiddenOf(id);
  return columns.filter((c) => c.always || !hid.has(c.key));
}
function saveHidden(id, set) {
  const all = { ...(getPref("tableCols", {}) || {}) };
  if (set.size) all[id] = [...set]; else delete all[id];
  return setPref("tableCols", all);
}

// Toolbar html: put it above a table. Buttons are wired by bindTableTools.
export function tableToolsHtml({ chooser = true } = {}) {
  return `<span class="table-tools" role="group" aria-label="Table tools">
    ${chooser ? `<button type="button" class="btn btn-ghost btn-sm" data-tt="cols" aria-haspopup="dialog">Columns</button>` : ""}
    <button type="button" class="btn btn-ghost btn-sm" data-tt="csv" title="Download the rows shown as a CSV file">CSV</button>
    <button type="button" class="btn btn-ghost btn-sm" data-tt="tsv" title="Copy the rows shown, ready to paste into Sheets">Copy as TSV</button>
  </span>`;
}

export function download(filename, text, type = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob(["﻿" + text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// opts: { id, columns: () => [{key,label,value?,always?}] (all columns), shown?: () => columns on screen (default: visibleColumns),
//         rows: () => rows on screen, filename, onChange }
export function bindTableTools(root, opts) {
  root.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-tt]");
    if (!b || !root.contains(b)) return;
    const shown = opts.shown ? opts.shown() : visibleColumns(opts.id, opts.columns());
    if (b.dataset.tt === "cols") return openChooser(b, opts);
    const rows = opts.rows();
    if (!rows.length) { toast("Nothing to export yet.", { type: "info" }); return; }
    const m = tableMatrix(shown, rows);
    if (b.dataset.tt === "csv") { download(`${opts.filename || opts.id}.csv`, toCsv(m)); toast(`Downloaded ${rows.length} rows.`, { type: "success" }); }
    else {
      try { await navigator.clipboard.writeText(toTsv(m)); toast(`Copied ${rows.length} rows. Paste into Sheets.`, { type: "success" }); }
      catch { toast("Couldn't copy. Use the CSV button instead.", { type: "error" }); }
    }
  });
}
function openChooser(anchor, opts) {
  const box = document.createElement("div");
  box.className = "cols-menu";
  const draw = () => {
    const hid = hiddenOf(opts.id);
    box.innerHTML = `<p class="small muted">Choose which columns to show.</p>${opts.columns().map((c) => `<label class="check cols-row"><input type="checkbox" data-col="${esc(c.key)}" ${hid.has(c.key) && !c.always ? "" : "checked"} ${c.always ? "disabled" : ""}/> ${esc(c.label)}</label>`).join("")}<button type="button" class="btn-link small" data-cols-reset>Reset to default</button>`;
  };
  draw();
  box.addEventListener("change", async (e) => {
    const k = e.target.dataset?.col;
    if (!k) return;
    const hid = hiddenOf(opts.id);
    if (e.target.checked) hid.delete(k); else hid.add(k);
    await saveHidden(opts.id, hid);
    opts.onChange?.();
  });
  box.addEventListener("click", async (e) => {
    if (!e.target.closest("[data-cols-reset]")) return;
    await saveHidden(opts.id, new Set());
    opts.onChange?.(); draw();
  });
  openPopover({ anchor, content: box, label: "Table columns", placement: "bottom-end", width: 240 });
}

// Text of an html cell (for exporting columns that are drawn as html).
export function htmlText(html) {
  const d = document.createElement("div");
  d.innerHTML = html;
  d.querySelectorAll(".sr-only").forEach((n) => n.remove());
  return d.textContent.replace(/\s+/g, " ").trim();
}

// ---- View state in the URL ----
// getView({period:"all"}, "holdings"): URL query, else the saved pref `view:<name>`, else the default.
export function getView(defaults, name) {
  const prefs = getPref(`view:${name}`, {}) || {};
  return readViewState(location.hash, defaults, prefs);
}
// setView(state, defaults, name): updates the hash query without a navigation or re-render, and remembers it as the pref.
export function setView(state, defaults, name) {
  const next = writeViewState(location.hash, state, defaults);
  if (next !== location.hash) history.replaceState(null, "", next);
  if (name) setPref(`view:${name}`, { ...(getPref(`view:${name}`, {}) || {}), ...state });
}
export const copyLinkHtml = () => `<button type="button" class="btn btn-ghost btn-sm" data-copy-link title="Copy a link that reopens this page exactly as you see it">Copy link to this view</button>`;
export function bindCopyLink(root) {
  root.addEventListener("click", async (e) => {
    if (!e.target.closest("[data-copy-link]")) return;
    const url = `${location.origin}${location.pathname}${location.hash}`;
    try { await navigator.clipboard.writeText(url); toast("Link copied.", { type: "success" }); }
    catch { toast(url, { type: "info", timeout: 12000 }); }
  });
}
export { hashParts };
