// FD-27 learning paths inside the Learn page: ordered lessons with per-member progress kept on the server
// (routes/e6.js /api/learn/paths). Admins also see every member's progress. Lessons themselves stay in learnContent.js.
import { esc, api, toast, can } from "../shared.js";
import { LESSONS } from "../learnContent.js";

const title = (id) => LESSONS.find((l) => l.id === id)?.title || id;

function pathHtml(p) {
  return `<section class="panel learn-path" aria-label="${esc(p.title)} path">
    <p><strong>${esc(p.title)}</strong> <span class="muted small">${p.done} of ${p.total} done · ${esc(p.summary)}</span></p>
    <ol>${p.lessons.map((l) => `<li class="${l.id === p.next ? "is-next" : ""}"><a href="#/learn" data-open="${esc(l.id)}">${esc(title(l.id))}</a>
      <button type="button" class="btn btn-ghost btn-sm" data-path="${esc(p.id)}" data-lesson="${esc(l.id)}" data-done="${l.done ? "0" : "1"}" aria-pressed="${l.done}">${l.done ? "Done (undo)" : "Mark done"}</button>${l.id === p.next ? ` <span class="badge badge-watch">Next</span>` : ""}</li>`).join("")}</ol></section>`;
}

export async function mountPaths(target) {
  if (!target || !can("member")) return;
  let d;
  try { d = await api("/api/learn/paths"); } catch { return; }
  const paint = () => {
    target.innerHTML = `<h3 class="sec-title">Learning paths</h3>${d.paths.map(pathHtml).join("")}
      ${d.members ? `<details class="panel"><summary>Member progress (admin)</summary><div class="table-wrap"><table class="data-table"><thead><tr><th>Member</th>${d.paths.map((p) => `<th class="num">${esc(p.title)}</th>`).join("")}</tr></thead><tbody>
        ${d.members.map((m) => `<tr><td>${esc(m.name)}</td>${d.paths.map((p) => `<td class="num">${m.paths[p.id] ?? 0} / ${p.total}</td>`).join("")}</tr>`).join("")}</tbody></table></div></details>` : ""}`;
    target.querySelectorAll("[data-path]").forEach((b) => b.addEventListener("click", async () => {
      try {
        const r = await api(`/api/learn/paths/${encodeURIComponent(b.dataset.path)}/${encodeURIComponent(b.dataset.lesson)}`, { method: "PUT", body: JSON.stringify({ done: b.dataset.done === "1" }) });
        d = { ...d, paths: r.paths }; paint();
      } catch (err) { toast(err.message, { type: "error" }); }
    }));
    target.querySelectorAll("[data-open]").forEach((a) => a.addEventListener("click", (e) => {
      e.preventDefault();
      const det = document.querySelector(`details[data-lesson="${a.dataset.open}"]`);
      if (det) { det.open = true; det.scrollIntoView({ behavior: "smooth", block: "start" }); }
    }));
  };
  paint();
}
