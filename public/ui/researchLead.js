// Plain-English lead for the top of Research Overview: what the company does, and what the fund thinks of it.
// Pure (returns HTML strings built from escaped parts), so it is unit-tested without a browser.
import { esc } from "../shared.js";
import { term } from "../glossary.js";

export const JARGON = ["peRatio", "peg", "fcfYield", "roic", "beta", "evEbitda"];

// First sentence or two of the company description, at most `max` characters, cut at a sentence end when possible.
export function whatItDoes(summary, max = 230) {
  const t = String(summary || "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("; "));
  return stop > 80 ? cut.slice(0, stop + 1) : `${cut.replace(/\s+\S*$/, "")}...`;
}

// "Fund view": held? weight, and what the thesis note says. position: row from /api/positions (weight is a fraction)
// or null; thesis: the research note or null; onWatchlist: boolean; ageDays: days since the thesis was updated.
export function fundView({ position, thesis, onWatchlist = false, ageDays = null }) {
  const held = position ? `The fund owns it${Number.isFinite(position.weight) ? `: ${(position.weight * 100).toFixed(1)}% of the fund` : ""}.` : onWatchlist ? "On the fund's watchlist, not owned." : "The fund does not own it or watch it yet.";
  const hasThesis = !!thesis?.thesis?.trim();
  const status = hasThesis
    ? `Thesis written${thesis.author ? ` by ${thesis.author}` : ""}${ageDays != null ? `, updated ${ageDays === 0 ? "today" : `${ageDays} day${ageDays === 1 ? "" : "s"} ago`}${ageDays > 90 ? " (due for a refresh)" : ""}` : ""}.`
    : position ? "No thesis written yet. A holding should have one." : "No thesis yet.";
  return { held, status, hasThesis };
}

export function leadHtml({ summary, position, thesis, onWatchlist, ageDays, base }) {
  const what = whatItDoes(summary);
  const fv = fundView({ position, thesis, onWatchlist, ageDays });
  return `<section class="research-lead panel" aria-label="In plain English">
    <p class="lead-what"><strong>What the company does.</strong> ${what ? esc(what) : `<span class="muted">No company description is available.</span>`}</p>
    <p class="lead-fund"><strong>Fund view.</strong> ${esc(fv.held)} ${esc(fv.status)} <a href="${esc(base)}/thesis">${fv.hasThesis ? "Open the thesis" : "Write one"}</a></p>
    <p class="lead-terms muted small">Tap the ? to learn: ${JARGON.map((k) => term(k)).join(" · ")}. <a href="#/glossary">Full glossary</a></p>
  </section>`;
}
