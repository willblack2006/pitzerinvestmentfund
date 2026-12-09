import { esc, api, fmtUSD, fmtPct, signed, pageHead, subTabs, currentMember, errorState, bindRetry, skeleton, emptyState } from "../shared.js";
import { IDEAS_TABS } from "./screener.js";
import { getView, setView } from "../ui/table.js";

export const title = "Pitches";

const STATUS_ORDER = ["voting", "draft", "approved", "executed", "rejected", "withdrawn"];
const STATUS_LABEL = { voting: "Voting open", draft: "Drafts", approved: "Approved: awaiting trade", executed: "Executed", rejected: "Rejected", withdrawn: "Withdrawn" };

export function statusPill(s) {
  return `<span class="status-pill status-${esc(s)}">${esc(s)}</span>`;
}

export async function mount(container) {
  container.innerHTML = subTabs(IDEAS_TABS, "#/pitches") + skeleton("rows", { label: "Loading pitches" });
  let rows;
  try {
    rows = await api("/api/pitches");
  } catch (err) {
    container.innerHTML = subTabs(IDEAS_TABS, "#/pitches") + pageHead("Pitches") + errorState({ title: "Couldn't load pitches.", detail: err.message, retryId: "page" });
    bindRetry(container, "page", () => mount(container));
    return;
  }
  const member = currentMember();
  // C3: members land on "Needs my vote"; filter and sort live in the URL (and are remembered).
  const FILTERS = [["needs", "Needs my vote"], ["all", "All"], ["voting", "Voting open"], ["mine", "My pitches"]];
  const SORTS = [["updated", "Recently updated"], ["newest", "Newest"], ["symbol", "Ticker"]];
  const defaults = { filter: member ? "needs" : "all", sort: "updated" };
  const v = getView(defaults, "pitches");
  const filter = FILTERS.some(([k]) => k === v.filter) ? v.filter : defaults.filter;
  const sort = SORTS.some(([k]) => k === v.sort) ? v.sort : "updated";
  const needsCount = member ? rows.filter((r) => r.status === "voting" && !r.iVoted && r.authorId !== member.id).length : 0;
  const keep = (r) => filter === "needs" ? r.status === "voting" && !r.iVoted && r.authorId !== member?.id
    : filter === "voting" ? r.status === "voting" : filter === "mine" ? r.authorId === member?.id || r.author === member?.name : true;
  const cmp = sort === "symbol" ? (a, b) => a.symbol.localeCompare(b.symbol) : sort === "newest" ? (a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) : () => 0;
  const shownRows = rows.filter(keep).sort(cmp);
  const groups = STATUS_ORDER.map((s) => [s, shownRows.filter((r) => r.status === s)]).filter(([, list]) => list.length);

  container.innerHTML = `
    ${subTabs(IDEAS_TABS, "#/pitches")}
    ${pageHead("Pitches", "Stock pitches move from draft to an investment-committee vote to execution. Every pitch records the price when it was made, so calls can be graded later.",
      `<a class="btn btn-primary" href="#/pitches/new">+ New pitch</a>`)}
    ${!member ? `<p class="notice page-pad-notice">Members vote on pitches. <button type="button" class="btn-link" data-signin>Sign in</button> to vote or write pitches under your name.</p>` : ""}
    <div class="filter-chips page-pad" role="group" aria-label="Filter pitches">
      ${FILTERS.filter(([k]) => member || k !== "needs").map(([k, l]) => `<button type="button" class="filter-chip" aria-pressed="${filter === k}" data-pf="${k}">${l}${k === "needs" && member ? ` <span class="filter-chip-n">${needsCount}</span>` : ""}</button>`).join("")}
      <span class="filter-sep" aria-hidden="true"></span>
      <label class="field-inline small">Sort <select id="pSort">${SORTS.map(([k, l]) => `<option value="${k}" ${sort === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
    </div>
    ${filter === "needs" && !groups.length && rows.length ? `<p class="notice page-pad-notice">You're all caught up: nothing is waiting on your vote. <button type="button" class="btn-link" data-pf="all">Show all pitches</button></p>` : ""}
    ${groups.length ? groups.map(([status, list]) => `
      <section class="pitch-group" aria-labelledby="g-${status}">
        <h3 id="g-${status}" class="group-title">${STATUS_LABEL[status]} <span class="count-pill">${list.length}</span></h3>
        <ul class="pitch-cards">
          ${list.map((p) => {
            const upside = p.basePrice && p.priceAtPitch ? p.basePrice / p.priceAtPitch - 1 : null;
            return `<li class="pitch-card">
              <a href="#/pitches/${p.id}" class="pitch-link">
                <span class="pitch-dir dir-${esc(p.direction)}">${esc(p.direction)}</span>
                <strong>${esc(p.symbol)}</strong> ${p.title ? `<span class="muted">(${esc(p.title)})</span>` : ""}
              </a>
              <div class="muted small">${esc(p.author)} · ${esc(p.createdAt.slice(0, 10))}${p.priceAtPitch ? ` · pitched at ${fmtUSD(p.priceAtPitch)}` : ""}${upside !== null ? ` · base case ${fmtPct(upside * 100)}` : ""}</div>
              ${p.status === "voting" ? `<div class="small">${p.blind ? `${p.voteTotal} vote${p.voteTotal === 1 ? "" : "s"} cast · split hidden until you vote` : `${p.voteCounts.yes} yes · ${p.voteCounts.no} no · ${p.voteCounts.abstain} abstain ${p.passing ? `<span class="tone-good">(passing)</span>` : ""}`}</div>` : ""}
            </li>`;
          }).join("")}
        </ul>
      </section>`).join("") : `${rows.length ? `<p class="muted page-pad">No pitches match this filter.</p>` : `<div class="page-pad-panel">${emptyState({ icon: "megaphone", title: "No pitches yet", body: "Start one from any research page (“Start a pitch”), or from the DCF on the Valuation tab to carry your target over.", action: currentMember() ? { label: "Write the first pitch", href: "#/pitches/new" } : null })}</div>`}`}`;
  container.onclick = (e) => {
    const b = e.target.closest("[data-pf]");
    if (!b) return;
    setView({ filter: b.dataset.pf }, defaults, "pitches");
    mount(container);
  };
  container.querySelector("#pSort")?.addEventListener("change", (e) => { setView({ sort: e.target.value }, { sort: "updated" }, "pitches"); mount(container); });
}
