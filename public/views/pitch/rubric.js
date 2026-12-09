// Pitch rubric (FD-25): five 1-5 scores a voter fills in, with averages next to the vote.
// Server: GET/PUT /api/pitches/:id/rubric. Averages stay hidden while voting is open until you vote or score.
import { esc, api as apiRaw, toast, currentMember } from "../../shared.js";
const api = (path, o = {}) => apiRaw(path, o.body !== undefined ? { ...o, body: JSON.stringify(o.body) } : o);

const LABEL = { thesis: "Thesis", valuation: "Valuation", risks: "Risks", catalysts: "Catalysts", sizing: "Sizing" };

export async function mount(el, pitchId) {
  if (!el) return;
  const draw = async () => {
    let r;
    try { r = await api(`/api/pitches/${pitchId}/rubric`); } catch (err) { el.innerHTML = `<p class="muted small">Rubric unavailable: ${esc(err.message)}</p>`; return; }
    const me = currentMember();
    const avg = r.averages;
    el.innerHTML = `<h3 id="rub-h">Rubric scores</h3>
      ${r.blind ? `<p class="small muted">${r.count} member(s) have scored. Averages stay hidden until you vote or score, so early scores don't sway you.</p>`
        : avg && avg.count ? `<p class="small"><strong>${avg.overall.toFixed(2)}</strong> / 5 overall (${avg.count} scorer${avg.count === 1 ? "" : "s"}) · ${Object.keys(LABEL).map((k) => `${LABEL[k]} ${avg.perCriterion[k].toFixed(1)}`).join(" · ")}</p>` : `<p class="small muted">Nobody has scored this pitch yet.</p>`}
      ${r.canScore && me ? `<form id="rubricForm" class="e4-rubric-grid"><p class="muted small">${esc(r.scale)}. Your scores are saved under your name.</p>
        ${r.criteria.map((c) => `<label title="${esc(c.help)}"><span>${esc(LABEL[c.key])} <span class="muted small">${esc(c.help)}</span></span>
          <select name="${c.key}" required><option value="">–</option>${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${r.mine?.[c.key] === n ? "selected" : ""}>${n}</option>`).join("")}</select></label>`).join("")}
        <input name="comment" maxlength="1000" placeholder="Optional comment" value="${esc(r.mine?.comment || "")}" />
        <button class="btn btn-primary btn-sm">${r.mine ? "Update my scores" : "Save my scores"}</button></form>` : ""}
      ${r.scores.length ? `<details class="small"><summary>Individual scores</summary><ul class="link-list">${r.scores.map((s) => `<li><strong>${esc(s.name)}</strong>: ${Object.keys(LABEL).map((k) => `${LABEL[k][0]}${s[k]}`).join(" ")}${s.comment ? ` <span class="muted">(${esc(s.comment)})</span>` : ""}</li>`).join("")}</ul></details>` : ""}`;
    el.querySelector("#rubricForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      try { await api(`/api/pitches/${pitchId}/rubric`, { method: "PUT", body: Object.fromEntries(new FormData(e.target).entries()) }); toast("Scores saved."); draw(); }
      catch (err) { toast(err.message, { type: "error" }); }
    });
  };
  await draw();
}
