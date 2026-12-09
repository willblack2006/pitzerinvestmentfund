// "How was this computed?" button + popover (i.X5). explainBtn(key, inputs) returns the button HTML;
// the popover opens from one delegated click handler, so it works on re-rendered markup too.
import { openPopover } from "./popover.js";
import { explainRows } from "../explainData.js";

const escAttr = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const esc = escAttr;

// inputs: [[label, "displayed value"], ...]
export function explainBtn(key, inputs = [], label = "How was this computed?") {
  return `<button type="button" class="explain-btn" data-explain="${escAttr(key)}" data-inputs="${escAttr(JSON.stringify(inputs))}" aria-label="${escAttr(label)}" aria-haspopup="dialog" title="${escAttr(label)}">i</button>`;
}

let wired = false;
export function wireExplain() {
  if (wired || typeof document === "undefined") return;
  wired = true;
  document.addEventListener("click", (ev) => {
    const btn = ev.target.closest?.(".explain-btn");
    if (!btn) return;
    ev.preventDefault();
    let inputs = [];
    try { inputs = JSON.parse(btn.dataset.inputs || "[]"); } catch { /* no inputs */ }
    const r = explainRows(btn.dataset.explain, inputs);
    if (!r) return;
    openPopover({
      anchor: btn, label: r.title, width: 320,
      content: `<div class="explain-pop"><h4>${esc(r.title)}</h4><p class="explain-formula">${esc(r.formula)}</p>
        ${r.inputs.length ? `<dl class="explain-inputs">${r.inputs.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` : ""}
        ${r.notes.map((n) => `<p class="muted small">${esc(n)}</p>`).join("")}</div>`,
    });
  });
}
