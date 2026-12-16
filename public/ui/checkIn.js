// Today's morning check-in: one ranked stack of cards from GET /api/today/check-in (server ranks, snoozes and caps).
// Each card has why-it-matters text and a next-action button (Open / Ask / Approve / Mark reviewed) and Snooze 1 day.
import { esc, api, toast } from "../shared.js";
import { firstWeekState, markDone } from "./firstWeek.js";

const ACTION_CLASS = { approve: "btn-primary", open: "btn-ghost", ask: "btn-ghost", review: "btn-ghost" };
const DEGRADED_LABEL = { decisions: "decisions", mine: "your names", fund: "the fund", brief: "the agent brief", earnings: "earnings dates", sectors: "sectors" };

export function cardHtml(c) {
  const actions = (c.actions || []).map((a) => {
    const cls = `btn ${ACTION_CLASS[a.kind] || "btn-ghost"} btn-sm`;
    if (a.kind === "open") return `<a class="${cls}" href="${esc(a.href)}">${esc(a.label)}</a>`;
    if (a.kind === "ask") return `<button type="button" class="${cls}" data-ask="${esc(a.question)}">${esc(a.label)}</button>`;
    if (a.kind === "approve") return `<button type="button" class="${cls}" data-ci-approve="${a.proposalId}">${esc(a.label)}</button>`;
    if (a.kind === "review") return `<button type="button" class="${cls}" data-ci-review="${esc(a.symbol)}">${esc(a.label)}</button>`;
    return "";
  }).join("");
  return `<li class="ci-card ci-${esc(c.group)}" data-ci-id="${esc(c.id)}">
    <div class="ci-body"><span class="badge ci-badge">${esc(c.groupLabel)}</span> <strong class="ci-title">${esc(c.title)}</strong>
      <p class="ci-why small">${esc(c.why)}</p></div>
    <div class="ci-actions">${actions}${c.snoozable ? `<button type="button" class="btn btn-ghost btn-sm" data-ci-snooze="${esc(c.id)}" title="Hide this until tomorrow">Snooze 1 day</button>` : ""}</div>
  </li>`;
}

export function checkInHtml(d, { showAll = false } = {}) {
  if (!d) return "";
  const cards = d.cards || [];
  const shown = showAll ? cards : cards.slice(0, 6);
  const miss = (d.degraded || []).map((k) => DEGRADED_LABEL[k] || k);
  return `<section class="panel check-in" aria-labelledby="ci-h">
    <div class="panel-head"><h3 id="ci-h" class="sec-title">Morning check-in <span class="count-pill">${cards.length}</span></h3>
      <span class="muted small">${d.snoozedCount ? `${d.snoozedCount} snoozed · ` : ""}No AI used to rank this</span></div>
    ${cards.length ? `<ol class="ci-list">${shown.map(cardHtml).join("")}</ol>` : `<p class="muted small">Nothing needs you this morning. ${d.mineCount ? "Your names are quiet." : `Follow a ticker or <a href="#/account">pick your sector</a> to see your names here.`}</p>`}
    ${cards.length > shown.length ? `<button type="button" class="btn-link small" data-ci-all>Show all ${cards.length}</button>` : ""}
    ${miss.length ? `<p class="muted small ci-degraded" role="status">Some parts were slow and are left out for now: ${esc(miss.join(", "))}. <button type="button" class="btn-link small" data-ci-retry>Try again</button></p>` : ""}
  </section>`;
}

export function firstWeekHtml(st) {
  if (!st?.show) return "";
  return `<section class="panel first-week" aria-labelledby="fw-h">
    <div class="panel-head"><h3 id="fw-h" class="sec-title">Your first week <span class="count-pill">${st.doneCount} of ${st.total}</span></h3>
      <button type="button" class="btn-link small" data-fw-dismiss>Hide</button></div>
    <ul class="fw-list">${st.steps.map((s) => `<li class="${s.done ? "fw-done" : ""}"><span aria-hidden="true">${s.done ? "✓" : "○"}</span>
      ${s.ask ? `<button type="button" class="btn-link" data-fw-step="${s.key}" data-ask="${esc(s.ask)}">${esc(s.label)}</button>` : `<a href="${esc(s.href)}" data-fw-step="${s.key}">${esc(s.label)}</a>`}
      <span class="muted small">${esc(s.hint)}</span></li>`).join("")}</ul>
  </section>`;
}

// Wire both cards inside `root`. ctx: { getData, setData, redraw, getPref, setPref }.
export function wireCheckIn(root, ctx) {
  root.querySelectorAll("[data-ci-snooze]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      await api("/api/today/check-in/snooze", { method: "POST", body: { id: b.dataset.ciSnooze } });
      const d = ctx.getData();
      ctx.setData({ ...d, cards: d.cards.filter((c) => c.id !== b.dataset.ciSnooze), snoozedCount: (d.snoozedCount || 0) + 1 });
      ctx.redraw();
    } catch (err) { b.disabled = false; toast(err.message, { type: "error" }); }
  }));
  root.querySelectorAll("[data-ci-approve]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      await api(`/api/agents/proposals/${b.dataset.ciApprove}/decide`, { method: "POST", body: { approve: true } });
      toast("Approved.", { type: "success" });
      const d = ctx.getData(), id = `approval-${b.dataset.ciApprove}`;
      ctx.setData({ ...d, cards: d.cards.filter((c) => c.id !== id) });
      ctx.redraw();
      window.dispatchEvent(new CustomEvent("pif:needs-changed"));
    } catch (err) { b.disabled = false; toast(err.message, { type: "error" }); }
  }));
  root.querySelectorAll("[data-ci-review]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      await api("/api/coverage/mark-reviewed", { method: "POST", body: { symbol: b.dataset.ciReview } });
      toast(`${b.dataset.ciReview} marked reviewed.`, { type: "success" });
      const d = ctx.getData();
      ctx.setData({ ...d, cards: d.cards.filter((c) => !(c.actions || []).some((a) => a.kind === "review" && a.symbol === b.dataset.ciReview)) });
      ctx.redraw();
    } catch (err) { b.disabled = false; toast(err.message, { type: "error" }); }
  }));
  root.querySelector("[data-ci-all]")?.addEventListener("click", () => { ctx.showAll(); });
  root.querySelector("[data-ci-retry]")?.addEventListener("click", () => ctx.reload());
  root.querySelector("[data-fw-dismiss]")?.addEventListener("click", async () => {
    await ctx.setPref("firstWeek", { ...(ctx.getPref("firstWeek", {}) || {}), done: ctx.getPref("firstWeek", {})?.done || [], dismissed: true });
    ctx.redraw();
  });
  root.querySelectorAll("[data-fw-step]").forEach((a) => a.addEventListener("click", async () => {
    await ctx.setPref("firstWeek", markDone(ctx.getPref("firstWeek", {}), a.dataset.fwStep));
    if (a.tagName === "BUTTON") ctx.redraw();
  }));
}

export { firstWeekState };
