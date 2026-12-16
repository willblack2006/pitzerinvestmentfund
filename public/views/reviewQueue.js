// Holding review queue (E5, FD-8): holdings ordered by review need, with the reasons. Segment of Portfolio > Holdings.
// Server: routes/earningsReview.js (GET /api/portfolio/review-queue). Read-only.
import { esc, api, can, toast, pageHead, subTabs, errorState, bindRetry, skeleton, emptyState } from "../shared.js";
import { PORTFOLIO_TABS } from "./portfolioTabs.js";

export const title = "Review queue";
const pct = (n) => (Number.isFinite(n) ? `${n < 0 ? "−" : ""}${Math.abs(n).toFixed(1)}%` : "—");
const LABEL = { review: "Time since review", drawdown: "Drawdown", thesis: "Thesis", earnings: "Earnings" };

export async function mount(container) {
  const head = subTabs(PORTFOLIO_TABS, "#/");
  container.innerHTML = head + skeleton("rows", { label: "Loading" });
  try {
    const [d, bear] = await Promise.all([api("/api/portfolio/review-queue"), api("/api/bear-cases").catch(() => ({ items: [] }))]);
    container.innerHTML = head + pageHead("Holding review queue", "Holdings in the order they need a look: time since last review, drawdown, thesis staleness and upcoming earnings. Scores are out of 100 and the points behind each are shown.") + `
      <div class="ew-wrap">
      ${d.missing.length ? `<ul class="muted small">${d.missing.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>` : ""}
      <p class="small">Go to the <a href="${d.links.coverage}">coverage matrix</a> to assign or mark reviewed, or the <a href="${d.links.journal}">decision journal</a> to see what we expected.</p>
      ${pitchReviewPanel(d.pitchReviews || [])}
      ${d.rows.length ? `<div class="table-scroll"><table class="mini-table"><caption class="sr-only">Holdings ordered by review need</caption>
        <thead><tr><th scope="col" class="left">Holding</th><th scope="col" class="num">Need</th><th scope="col" class="left">Why</th><th scope="col" class="num">vs cost</th><th scope="col" class="num">From 1y high</th><th scope="col" class="left">Last reviewed</th><th scope="col" class="left">Points</th></tr></thead>
        <tbody>${d.rows.map((r) => `<tr><th scope="row" class="left"><a href="#/research/${encodeURIComponent(r.symbol)}">${esc(r.symbol)}</a></th>
          <td class="num"><strong>${r.score}</strong></td><td class="left">${esc(r.reasons.join("; "))}</td><td class="num">${pct(r.gainPct)}</td><td class="num">${pct(r.fromHighPct)}</td>
          <td class="left">${r.neverReviewed ? `<span class="e4-flag">never reviewed</span>` : esc(r.lastReviewed)}${r.stale && !r.neverReviewed ? ` <span class="e4-flag">stale</span>` : ""}<div class="muted small">${r.owner ? `Owner: ${esc(r.owner.name)}` : "No owner"}</div></td><td class="left small muted">${r.parts.map((p) => `${LABEL[p.key]} ${p.points}`).join(", ")}</td></tr>`).join("")}</tbody></table></div>` : emptyState({ icon: "briefcase", title: "No holdings", body: "Nothing to review yet." })}
      ${bearPanel(bear)}</div>`;
    container.querySelector("#bcDry")?.addEventListener("click", async () => {
      const out = container.querySelector("#bcOut");
      try {
        const r = await api("/api/bear-cases/dry-run", { method: "POST", body: {} });
        out.textContent = r.dryRunNote || r.reason || r.status;
        if (r.planned?.length) out.textContent += ` Holdings: ${r.planned.join(", ")}.`;
      } catch (e) { toast(e.message, { type: "error" }); }
    });
  } catch (err) {
    container.innerHTML = head + errorState({ title: "Couldn't load the review queue.", detail: err.message, retryId: "page" });
    bindRetry(container, "page", () => mount(container));
  }
}

// FD-33: this month's bear cases (posted to the feed) and why a month was skipped. Admins can run a dry run.
function bearPanel(b) {
  const items = (b.items || []).filter((i) => i.month === b.month);
  return `<section class="panel"><h3>Monthly bear cases</h3>
    <p class="muted small">Once a month the agent system argues the case against each holding, within the AI budget. Results post to the <a href="#/feed">feed</a>. When AI is off or the budget is spent, the month is skipped and the reason is recorded here.</p>
    ${items.length ? `<ul class="link-list">${items.map((i) => `<li>${i.symbol ? `<a href="#/research/${encodeURIComponent(i.symbol)}/thesis">${esc(i.symbol)}</a>: ${i.status === "done" ? esc(String(i.body?.bearCase || "").slice(0, 240)) : esc(i.status)}` : `Skipped: ${esc(i.reason)}`}</li>`).join("")}</ul>` : `<p class="muted small">Nothing recorded for ${esc(b.month)} yet.</p>`}
    ${can("admin") ? `<p class="no-print"><button class="btn btn-ghost btn-sm" id="bcDry">Dry run</button> <span class="muted small" id="bcOut">Lists who would be asked and checks the budget. No model is called and nothing is saved.</span></p>` : ""}</section>`;
}

// Pitches whose review date passed or whose tripwire tripped, with no review written yet.
function pitchReviewPanel(rows) {
  if (!rows.length) return "";
  return `<section class="panel"><h3>Pitches to review</h3>
    <p class="muted small">A pitch's review date has passed or one of its tripwires tripped. Writing the review saves a decision-journal entry that starts from the thesis and the numbers.</p>
    <ul class="link-list">${rows.map((r) => `<li><a href="#/pitches/${r.pitchId}">${esc(r.direction)} ${esc(r.symbol)}${r.title ? `: ${esc(r.title)}` : ""}</a> <span class="muted small">${esc(r.reasons.join("; "))}</span>
      ${can("member") ? ` <a class="btn btn-ghost btn-sm" href="#/pitches/${r.pitchId}">Write review</a>` : ""}</li>`).join("")}</ul></section>`;
}
