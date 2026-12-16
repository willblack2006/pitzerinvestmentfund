// "Trades and outcome" panel on the pitch page: the trades linked to the pitch, what they cost and are worth now,
// the return since execution against SPY, the follow-through that was set up, and the review.
// Server: GET /api/pitches/:id/outcome, GET/POST /api/pitches/:id/review-draft|review (lib/pitchLifecycle.js).
import { esc, api as apiRaw, toast, fmtUSD, fmtPct, can } from "../../shared.js";
const api = (path, o = {}) => apiRaw(path, o.body !== undefined ? { ...o, body: JSON.stringify(o.body) } : o);
const pc = (x) => (Number.isFinite(x) ? fmtPct(x * 100, 1) : "n/a");

export async function mount(box, pitch) {
  if (!box) return;
  let o, draft = null;
  try {
    [o, draft] = await Promise.all([api(`/api/pitches/${pitch.id}/outcome`), api(`/api/pitches/${pitch.id}/review-draft`).catch(() => null)]);
  } catch (err) { box.innerHTML = `<h3>Trades and outcome</h3><p class="muted small">Unavailable: ${esc(err.message)}</p>`; return; }
  const wires = draft?.tripwires || [];
  const trades = o.trades.length
    ? `<table class="mini-table"><caption class="sr-only">Linked trades</caption><thead><tr><th scope="col" class="left">Date</th><th scope="col" class="left">Type</th><th scope="col" class="num">Shares</th><th scope="col" class="num">Price</th></tr></thead>
        <tbody>${o.trades.map((t) => `<tr><td class="left">${esc(t.date)}</td><td class="left">${esc(t.type)}</td><td class="num">${t.shares}</td><td class="num">${fmtUSD(t.price)}</td></tr>`).join("")}</tbody></table>
       <p class="small">Cost ${fmtUSD(o.cost)} · worth now ${o.currentValue != null ? fmtUSD(o.currentValue) : "n/a"} (${o.shares} shares)${o.soldShares ? ` · sold for ${fmtUSD(o.proceeds)}` : ""}</p>
       <p class="small"><strong>Return since ${esc(o.executedAt || o.firstDate)}: ${pc(o.returnPct)}</strong> · SPY, same dates: ${pc(o.spyReturn)}${o.vsSpy != null ? ` · ${o.vsSpy >= 0 ? "ahead of" : "behind"} SPY by ${Math.abs(o.vsSpy * 100).toFixed(1)} points` : ""}</p>
       ${o.spyNote ? `<p class="muted small">${esc(o.spyNote)}</p>` : ""}`
    : `<p class="muted small">No trades are linked to this pitch yet. When recording a trade, pick this pitch under "Linked pitch" and it will show here.${can("trade") ? ` <a href="#/transactions?symbol=${encodeURIComponent(pitch.symbol)}">Record a trade</a>` : ""}</p>`;
  const wireHtml = wires.length ? `<p class="small"><strong>Follow-through</strong></p><ul class="small">${wires.map((w) => `<li>${esc(w.note || w.kind)}: ${esc(w.status)}${w.dueDate ? `, by ${esc(w.dueDate)}` : ""}</li>`).join("")}</ul>` : "";
  const review = draft?.journalId
    ? `<p class="small">Review written. <a href="#/journal">See it in the decision journal</a>.</p>`
    : can("member") && ["approved", "executed"].includes(pitch.status) ? `<button type="button" class="btn btn-ghost btn-sm" id="reviewBtn">Write review</button>` : "";
  box.innerHTML = `<h3 id="outc-h">Trades and outcome</h3>${trades}${wireHtml}${review}<div id="reviewForm"></div>`;
  box.querySelector("#reviewBtn")?.addEventListener("click", () => {
    const f = box.querySelector("#reviewForm");
    f.innerHTML = `<form class="stack-sm"><label class="field-block small">Review (starts from the numbers; say what happened and what we learned)<textarea name="note" rows="9">${esc(draft.text)}</textarea></label>
      <button class="btn btn-primary btn-sm">Save to the decision journal</button></form>`;
    f.querySelector("form").addEventListener("submit", async (e) => {
      e.preventDefault();
      try { await api(`/api/pitches/${pitch.id}/review`, { method: "POST", body: { note: e.target.note.value } }); toast("Review saved to the journal.", { type: "success" }); mount(box, pitch); }
      catch (err) { toast(err.message, { type: "error" }); }
    });
  });
}
