// Sizing helper (E5, FD-4) on the pitch form: suggests a size from conviction (the confidence field), volatility and the
// policy caps, and shows each step. Advisory only: it never fills in or saves the size field.
import { esc, api } from "../../shared.js";

const pct = (n) => (Number.isFinite(n) ? `${n}%` : "—");

export function mount(box, form) {
  box.innerHTML = `<div class="sz-panel"><div><strong>Sizing helper</strong> <span class="muted small">Advisory only: nothing here changes the pitch.</span>
    <label class="small">Conviction (1 to 5) <select id="szConv"><option value="">From confidence</option>${[1, 2, 3, 4, 5].map((n) => `<option value="${n}">${n}</option>`).join("")}</select></label>
    <button type="button" class="btn btn-ghost btn-sm" id="szGo">Suggest a size</button></div><div id="szOut" class="small" aria-live="polite"></div></div>`;
  const out = box.querySelector("#szOut");
  box.querySelector("#szGo").addEventListener("click", async () => {
    const sym = form.symbol.value.trim().toUpperCase();
    const conv = box.querySelector("#szConv").value || form.confidencePct?.value || "";
    if (!sym) { out.textContent = "Enter the ticker first."; return; }
    out.textContent = "Working it out…";
    try {
      const r = await api(`/api/sizing/${encodeURIComponent(sym)}?conviction=${encodeURIComponent(conv)}&direction=${encodeURIComponent(form.direction.value)}`);
      out.innerHTML = `${r.suggestedPct != null ? `<p><span class="sz-big">${pct(r.suggestedPct)}</span> of the fund suggested${r.binding ? ` (held down by the ${esc(r.binding)})` : ""}. Currently held: ${pct(r.currentPct)}.</p>` : ""}
        ${r.steps.length ? `<ol class="sz-steps">${r.steps.map((s) => `<li><strong>${esc(s.label)}:</strong> ${esc(s.value)}${s.note ? `. ${esc(s.note)}` : ""}</li>`).join("")}</ol>` : ""}
        ${r.caps.length ? `<ul class="sz-steps">${r.caps.map((c) => `<li>${esc(c.label)}: limit ${pct(c.limitPct)}, now ${pct(c.currentPct)}, room ${pct(c.roomPct)}</li>`).join("")}</ul>` : ""}
        ${[...(r.missing || []), r.note].filter(Boolean).map((m) => `<p class="muted">${esc(m)}</p>`).join("")}`;
    } catch (e) { out.textContent = `Couldn't suggest a size: ${e.message}`; }
  });
}
