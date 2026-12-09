// Multi-select bar for ticker tables (S3, S5): "Compare selected", "Add to list", and (watchlists) "Move to…".
import { esc, api, toast, invalidateContext } from "../shared.js";

export const bulkCheck = (symbol) => `<td class="bulk-cell"><input type="checkbox" data-bulk="${esc(symbol)}" aria-label="Select ${esc(symbol)}" /></td>`;
export const bulkHead = () => `<th scope="col" class="bulk-cell"><input type="checkbox" data-bulk-all aria-label="Select all rows" /></th>`;

export function bulkBarHtml({ move = false } = {}) {
  return `<div class="bulk-bar hidden" role="region" aria-label="Selected rows" aria-live="polite">
    <span class="bulk-n small" data-bulk-n></span>
    <button type="button" class="btn btn-ghost btn-sm" data-bulk-compare>Compare selected</button>
    <label class="field-inline small">${move ? "Move to" : "Add to list"} <select data-bulk-target aria-label="${move ? "Move selected to a list" : "Add selected to a list"}"><option value="">Choose a list…</option></select></label>
    <button type="button" class="btn btn-primary btn-sm" data-bulk-go disabled>${move ? "Move" : "Add"}</button>
    <button type="button" class="btn btn-ghost btn-sm" data-bulk-clear>Clear</button>
  </div>`;
}

// An editable list a member can add to: fund watchlist, following, own or shared custom lists.
export const editableLists = (lists, exceptKey) => lists.filter((l) => l.canEdit && l.kind !== "holdings" && l.key !== exceptKey);

export async function bindBulk(root, { move = false, fromKey = null, onMoved = null } = {}) {
  const bar = root.querySelector(".bulk-bar");
  root._bulkCtl?.abort();               // re-binding after a re-render must not stack listeners
  const ctl = new AbortController();
  root._bulkCtl = ctl;
  if (!bar) return { selected: () => [], clear() {} };
  let lists = [];
  try { lists = editableLists(await api("/api/watchlists"), fromKey); } catch { /* signed out: the bar stays inert */ }
  const sel = bar.querySelector("[data-bulk-target]");
  sel.insertAdjacentHTML("beforeend", lists.map((l) => `<option value="${esc(l.key)}">${esc(l.name)}</option>`).join(""));
  const boxes = () => [...root.querySelectorAll("[data-bulk]")];
  const selected = () => boxes().filter((b) => b.checked).map((b) => b.dataset.bulk);
  const refresh = () => {
    const n = selected().length;
    bar.classList.toggle("hidden", !n);
    bar.querySelector("[data-bulk-n]").textContent = `${n} selected`;
    bar.querySelector("[data-bulk-go]").disabled = !sel.value;
    bar.querySelector("[data-bulk-compare]").disabled = n < 2 || n > 6;
    bar.querySelector("[data-bulk-compare]").title = n < 2 ? "Select at least 2" : n > 6 ? "Compare up to 6 at a time" : "";
  };
  const clear = () => { boxes().forEach((b) => (b.checked = false)); const all = root.querySelector("[data-bulk-all]"); if (all) all.checked = false; refresh(); };
  root.addEventListener("change", (e) => {
    if (e.target.matches("[data-bulk-all]")) boxes().forEach((b) => (b.checked = e.target.checked));
    if (e.target.matches("[data-bulk], [data-bulk-all], [data-bulk-target]")) refresh();
  }, { signal: ctl.signal });
  root.addEventListener("click", async (e) => {
    if (e.target.closest("[data-bulk-clear]")) clear();
    else if (e.target.closest("[data-bulk-compare]")) location.hash = `#/compare/${selected().join(",")}`;
    else if (e.target.closest("[data-bulk-go]")) {
      const syms = selected(), key = sel.value, name = lists.find((l) => l.key === key)?.name || "the list";
      let ok = 0, dup = 0;
      for (const symbol of syms) {
        try { await api(`/api/watchlists/${encodeURIComponent(key)}/items`, { method: "POST", body: JSON.stringify({ symbol, sourcedFrom: move ? "moved" : "bulk add" }) }); ok++; }
        catch (err) { if (/already/i.test(err.message)) dup++; else { toast(err.message, { type: "error" }); return; } }
      }
      if (move && fromKey) {
        for (const symbol of syms) await api(`/api/watchlists/${encodeURIComponent(fromKey)}/items/${encodeURIComponent(symbol)}`, { method: "DELETE" }).catch(() => {});
      }
      invalidateContext();
      toast(`${move ? "Moved" : "Added"} ${ok + dup} to ${name}${dup ? ` (${dup} already there)` : ""}.`, { type: "success" });
      clear();
      onMoved?.();
    }
  }, { signal: ctl.signal });
  return { selected, clear, refresh };
}
