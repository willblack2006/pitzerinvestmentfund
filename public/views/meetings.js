// Ideas > Pitches segments: #/meetings[/:id] (agenda, minutes, votes, actions; printable), #/pipeline (idea stages),
// #/coverage (who covers what, last reviewed), #/journal (decision journal). Server: routes/meetings.js.
import { ptDay } from "../ui/dates.js";
import { esc, api as apiRaw, can, toast, pageHead, subTabs, errorState, bindRetry, skeleton, emptyState, fmtRatio, currentMember, confirmAction, promptAction } from "../shared.js";
import { IDEAS_TABS } from "./screener.js";
import { mySectors, sectorChip } from "../ui/sectorLens.js";
const api = (path, o = {}) => apiRaw(path, o.body !== undefined ? { ...o, body: JSON.stringify(o.body) } : o);

export const title = (p) => ({ meetings: "Meetings", pipeline: "Idea pipeline", coverage: "Coverage", journal: "Decision journal" }[p.kind] || "Meetings");

const DASH = "—";
const day = (v) => (v ? esc(String(v).slice(0, 10)) : DASH);
const head = (href) => subTabs(IDEAS_TABS, href);
const form = (container, sel, fn) => container.querySelector(sel)?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = Object.fromEntries(new FormData(e.target).entries());
  try { await fn(fd, e.target); } catch (err) { toast(err.message, { type: "error" }); }
});

export async function mount(container, params = {}) {
  const kind = params.kind || "meetings";
  const href = { meetings: "#/meetings", pipeline: "#/pipeline", coverage: "#/coverage", journal: "#/journal" }[kind];
  container.innerHTML = head(href) + skeleton("rows", { label: "Loading" });
  const reload = () => mount(container, params);
  try {
    if (kind === "pipeline") await pipeline(container, href, reload);
    else if (kind === "coverage") await coverage(container, href, reload);
    else if (kind === "journal") await journal(container, href, reload);
    else if (params.id) await meeting(container, href, params.id, reload);
    else await meetingList(container, href, reload);
  } catch (err) {
    container.innerHTML = head(href) + errorState({ title: "Couldn't load this.", detail: err.message, retryId: "page" });
    bindRetry(container, "page", reload);
  }
}

// ---------- Meetings ----------
async function meetingList(container, href, reload) {
  const [rows, actions] = await Promise.all([api("/api/meetings"), api("/api/meetings/actions")]);
  const me = currentMember();
  const today = ptDay();
  container.innerHTML = head(href) + pageHead("Meetings", "Create a meeting and the agenda builds itself from pitches awaiting a vote, upcoming earnings for holdings, policy breaches and open action items.") + `<div class="e4-wrap">
    ${can("member") ? `<form class="e4-form" id="newMeeting"><label>Title <input name="title" maxlength="200" placeholder="Weekly meeting" /></label>
      <label>Date <input type="date" name="date" value="${today}" required /></label><button class="btn btn-primary btn-sm">Create meeting and build agenda</button></form>` : `<p class="muted small">Sign in to create a meeting.</p>`}
    <section class="panel"><h3>Meetings</h3>${rows.length ? `<table class="data-table"><thead><tr><th class="left">Date</th><th class="left">Title</th><th>Status</th><th class="num">Items</th><th class="num">Open actions</th><th class="left">Created by</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td class="left">${day(r.meeting_date)}</td><td class="left"><a href="#/meetings/${r.id}">${esc(r.title)}</a></td><td>${esc(r.status)}</td><td class="num">${r.items}</td><td class="num">${r.openActions}</td><td class="left">${esc(r.created_by)}</td></tr>`).join("")}</tbody></table>`
      : emptyState({ icon: "doc", title: "No meetings yet", body: "Create one above. The agenda is filled from what the club has open right now." })}</section>
    <section class="panel"><h3>Open action items${me ? "" : ""}</h3>${actions.length ? `<ul class="link-list">${actions.map((a) => `<li>${esc(a.text)} <span class="muted small">— ${esc(a.assignee_name || "unassigned")}${a.due_date ? `, due ${day(a.due_date)}` : ""} (<a href="#/meetings/${a.meeting_id}">${day(a.meeting_date)}</a>)</span>${a.due_date && a.due_date < today ? ` <span class="e4-late small">overdue</span>` : ""}</li>`).join("")}</ul>` : `<p class="muted small">None open.</p>`}</section></div>`;
  form(container, "#newMeeting", async (fd) => { const m = await api("/api/meetings", { method: "POST", body: fd }); location.hash = `#/meetings/${m.id}`; });
}

async function meeting(container, href, id, reload) {
  const m = await api(`/api/meetings/${encodeURIComponent(id)}`);
  const ed = m.canEdit;
  const today = ptDay();
  const memberOpts = (sel) => `<option value="">Unassigned</option>${m.members.map((x) => `<option value="${x.id}" ${String(sel) === String(x.id) ? "selected" : ""}>${esc(x.name)}</option>`).join("")}`;
  const KIND = { pitch: "Pitch vote", earnings: "Earnings", breach: "Policy breach", action: "Open action", custom: "Item" };
  const itemHtml = (it) => {
    const acts = m.actions.filter((a) => a.item_id === it.id);
    const hasVotes = it.vote_yes != null || it.vote_no != null || it.vote_abstain != null;
    return `<article class="e4-item" data-item="${it.id}"><span class="e4-kind">${esc(KIND[it.kind] || it.kind)}</span>
      <h4>${it.symbol ? `<a href="#/research/${encodeURIComponent(it.symbol)}">${esc(it.title)}</a>` : esc(it.title)}${it.pitch_id ? ` <a class="small" href="#/pitches/${it.pitch_id}">open pitch</a>` : ""}</h4>
      ${it.detail ? `<p class="muted small">${esc(it.detail)}</p>` : ""}
      ${it.pitch_id ? `<p class="small">Pitch status: <strong>${esc(it.pitchStatus || "deleted")}</strong>${it.liveVotes ? `. Recorded in the app: ${it.liveVotes.yes} yes, ${it.liveVotes.no} no, ${it.liveVotes.abstain} abstain.` : ". The split is hidden while voting is open."}</p>` : ""}
      ${hasVotes ? `<p class="small print-only-show">Vote in the room: ${it.vote_yes ?? DASH} yes, ${it.vote_no ?? DASH} no, ${it.vote_abstain ?? DASH} abstain.</p>` : ""}
      ${it.decision ? `<p class="small"><strong>Decision:</strong> ${esc(it.decision)}</p>` : ""}
      ${it.minutes ? `<div class="print-only"><strong>Minutes:</strong> ${esc(it.minutes)}</div>` : ""}
      ${ed ? `<form class="e4-edit item-form" data-id="${it.id}"><label class="field-block small">Minutes<textarea name="minutes" maxlength="8000">${esc(it.minutes)}</textarea></label>
        <label class="field-block small">Decision <input name="decision" maxlength="1000" value="${esc(it.decision)}" placeholder="e.g. Approved at 3% size" /></label>
        <div class="e4-votes small">Votes: yes <input type="number" min="0" name="vote_yes" value="${it.vote_yes ?? ""}" /> no <input type="number" min="0" name="vote_no" value="${it.vote_no ?? ""}" /> abstain <input type="number" min="0" name="vote_abstain" value="${it.vote_abstain ?? ""}" />
          ${it.pitch_id && it.pitchStatus !== "voting" ? `<button type="button" class="btn btn-ghost btn-sm" data-copyvotes="${it.id}">Copy the pitch's recorded vote</button>` : ""}</div>
        <div><button class="btn btn-primary btn-sm">Save item</button> <button type="button" class="btn btn-ghost btn-sm" data-delitem="${it.id}">Remove</button></div></form>` : ""}
      ${acts.length ? `<ul class="link-list small">${acts.map(actHtml).join("")}</ul>` : ""}
      ${ed ? `<form class="e4-form e4-edit act-form" data-item="${it.id}"><label>Action <input name="text" maxlength="500" required placeholder="What needs doing" /></label>
        <label>Assign to <select name="assigneeId">${memberOpts("")}</select></label><label>Due <input type="date" name="dueDate" /></label><button class="btn btn-ghost btn-sm">Add action</button></form>` : ""}
    </article>`;
  };
  const actHtml = (a) => `<li>${a.status === "done" ? "✓ " : "○ "}${esc(a.text)} <span class="muted">— ${esc(a.assignee_name || "unassigned")}${a.due_date ? `, due ${day(a.due_date)}` : ""}${a.status === "open" && a.due_date && a.due_date < today ? ` <span class="e4-late">overdue</span>` : ""}</span>
      ${(ed || a.assignee_id === currentMember()?.id) ? `<button type="button" class="btn btn-ghost btn-sm no-print" data-toggle="${a.id}" data-to="${a.status === "done" ? "open" : "done"}">${a.status === "done" ? "Reopen" : "Mark done"}</button>` : ""}</li>`;
  container.innerHTML = head(href) + pageHead(esc(m.title), `${day(m.meeting_date)} · ${esc(m.status)} · created by ${esc(m.created_by)}`,
    `<button type="button" class="btn btn-ghost btn-sm no-print" id="printBtn">Print</button>`) + `<div class="e4-wrap">
    <p class="small no-print"><a href="#/meetings">All meetings</a></p>
    ${m.agenda_notes.length ? `<div class="notice" role="note"><ul class="link-list small">${m.agenda_notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></div>` : ""}
    ${ed ? `<form class="e4-form no-print" id="metaForm"><label>Title <input name="title" value="${esc(m.title)}" maxlength="200" /></label><label>Date <input type="date" name="date" value="${esc(m.meeting_date)}" /></label>
      <label>Status <select name="status"><option value="planned" ${m.status === "planned" ? "selected" : ""}>Planned</option><option value="held" ${m.status === "held" ? "selected" : ""}>Held</option></select></label>
      <button class="btn btn-primary btn-sm">Save</button> <button type="button" class="btn btn-ghost btn-sm" id="rebuildBtn">Refresh agenda</button> <button type="button" class="btn btn-ghost btn-sm" id="delMeeting">Delete</button></form>` : `<p class="muted small no-print">Only the author or an admin can edit the minutes.</p>`}
    <section aria-label="Agenda">${m.items.length ? m.items.map(itemHtml).join("") : emptyState({ icon: "doc", title: "Nothing on the agenda", body: "No pitches are open for a vote, no earnings or breaches were found, and there are no open actions. Add your own item below." })}</section>
    ${ed ? `<form class="e4-form no-print" id="addItem"><label>Add an item <input name="title" maxlength="300" required placeholder="Topic" /></label><button class="btn btn-ghost btn-sm">Add</button></form>` : ""}
    ${m.notes || ed ? `<section class="panel"><h3>General notes</h3>${m.notes ? `<div class="print-only">${esc(m.notes)}</div>` : ""}${ed ? `<form id="notesForm" class="e4-edit"><textarea name="notes" maxlength="8000" style="width:100%;min-height:5rem">${esc(m.notes)}</textarea><button class="btn btn-primary btn-sm">Save notes</button></form>` : `<p class="small" style="white-space:pre-wrap">${esc(m.notes)}</p>`}</section>` : ""}
    <section class="panel"><h3>All action items</h3>${m.actions.length ? `<ul class="link-list small">${m.actions.map(actHtml).join("")}</ul>` : `<p class="muted small">None yet.</p>`}</section></div>`;

  const put = (path, body, method = "PUT") => api(`/api/meetings/${m.id}${path}`, { method, body });
  container.querySelector("#printBtn")?.addEventListener("click", () => window.print());
  form(container, "#metaForm", async (fd) => { await put("", fd); toast("Saved."); reload(); });
  container.querySelector("#rebuildBtn")?.addEventListener("click", async () => { const r = await put("/rebuild", {}, "POST"); toast(r.added ? `Added ${r.added} item(s).` : "Agenda is already up to date."); reload(); });
  container.querySelector("#delMeeting")?.addEventListener("click", async () => { if (!(await confirmAction({ title: "Delete this meeting?", body: "Its minutes and action items go with it.", confirmLabel: "Delete", danger: true }))) return; await put("", undefined, "DELETE"); location.hash = "#/meetings"; });
  form(container, "#addItem", async (fd) => { await put("/items", fd, "POST"); reload(); });
  form(container, "#notesForm", async (fd) => { await put("", { notes: fd.notes }); toast("Saved."); });
  container.querySelectorAll(".item-form").forEach((f) => f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(f).entries());
    try { await put(`/items/${f.dataset.id}`, fd); toast("Saved."); } catch (err) { toast(err.message, { type: "error" }); }
  }));
  container.querySelectorAll("[data-copyvotes]").forEach((b) => b.addEventListener("click", async () => { try { await put(`/items/${b.dataset.copyvotes}`, { copyPitchVotes: true }); reload(); } catch (err) { toast(err.message, { type: "error" }); } }));
  container.querySelectorAll("[data-delitem]").forEach((b) => b.addEventListener("click", async () => { await put(`/items/${b.dataset.delitem}`, undefined, "DELETE"); reload(); }));
  container.querySelectorAll(".act-form").forEach((f) => f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(f).entries());
    try { await put("/actions", { ...fd, itemId: f.dataset.item }, "POST"); reload(); } catch (err) { toast(err.message, { type: "error" }); }
  }));
  container.querySelectorAll("[data-toggle]").forEach((b) => b.addEventListener("click", async () => { try { await put(`/actions/${b.dataset.toggle}`, { status: b.dataset.to }); reload(); } catch (err) { toast(err.message, { type: "error" }); } }));
}

// ---------- Idea pipeline ----------
async function pipeline(container, href, reload) {
  const d = await api("/api/ideas/pipeline");
  const labels = Object.fromEntries(d.stages.map((s) => [s.key, s.label]));
  const canMove = can("member");
  const total = d.stages.reduce((n, s) => n + s.cards.length, 0);
  container.innerHTML = head(href) + pageHead("Idea pipeline", "Stages follow the pitches, watchlists and holdings the fund already has. Move an idea by hand and it stays there until you set it back to automatic. Every move is logged.") + `<div class="e4-wrap">
    ${total ? `<div class="e4-board">${d.stages.map((s) => `<section class="e4-col" aria-label="${esc(s.label)}"><h3>${esc(s.label)} <span class="muted small">(${s.cards.length})</span></h3>
      ${s.cards.map((c) => `<div class="e4-card"><a class="symbol-cell" href="#/research/${encodeURIComponent(c.symbol)}">${esc(c.symbol)}</a>
        <span class="muted small">${[c.held && "held", c.onWatchlist && "watchlist", c.pitchStatus && `pitch ${c.pitchStatus}`].filter(Boolean).join(", ") || "no source"}${c.manual ? " · moved by hand" : ""}</span>
        ${c.pitchId ? `<a class="small" href="#/pitches/${c.pitchId}">${esc(c.pitchTitle || "pitch")}</a>` : can("member") ? `<a class="small" href="#/pitches/new/${encodeURIComponent(c.symbol)}?from=desk">Start a pitch from this</a>` : ""}
        ${canMove ? `<select class="mv" data-sym="${esc(c.symbol)}" aria-label="Move ${esc(c.symbol)}"><option value="">Move to…</option>${d.stages.filter((x) => x.key !== s.key).map((x) => `<option value="${x.key}">${esc(x.label)}</option>`).join("")}${c.manual ? `<option value="auto">Back to automatic</option>` : ""}</select>` : ""}</div>`).join("") || `<p class="muted small">Empty</p>`}</section>`).join("")}</div>`
      : emptyState({ icon: "crosshair", title: "No ideas yet", body: "Ideas appear when something is on a watchlist, has a thesis note or a pitch, or is held." })}
    <section class="panel"><h3>Recent moves</h3>${d.log.length ? `<ul class="link-list small">${d.log.map((l) => `<li>${day(l.at)} <strong>${esc(l.symbol)}</strong>: ${esc(labels[l.from_stage] || l.from_stage || "new")} → ${esc(labels[l.to_stage] || l.to_stage)} <span class="muted">by ${esc(l.moved_by)}${l.note ? ` — ${esc(l.note)}` : ""}</span></li>`).join("")}</ul>` : `<p class="muted small">No moves yet.</p>`}</section></div>`;
  container.querySelectorAll(".mv").forEach((s) => s.addEventListener("change", async () => {
    if (!s.value) return;
    try { await api("/api/ideas/pipeline/move", { method: "POST", body: { symbol: s.dataset.sym, stage: s.value === "auto" ? null : s.value } }); reload(); } catch (err) { toast(err.message, { type: "error" }); }
  }));
}

// ---------- Coverage ----------
let covLens = false; // "My sector" chip on the Coverage page
async function coverage(container, href, reload) {
  const mine = mySectors();
  const q = covLens && mine.length ? `?sector=${encodeURIComponent(mine.join(","))}` : "";
  const d = await api(`/api/coverage${q}`);
  const me = currentMember();
  const canAssign = !!(me && (me.isAdmin || me.canTrade));
  const sub = `Who owns and covers each holding, and when it was last reviewed. Stale means no review in ${d.staleDays} days (or never).`;
  container.innerHTML = head(href) + pageHead("Coverage", sub) + `<div class="e4-wrap">
    <div class="filter-chips">${sectorChip(covLens, { id: "covLens" })}</div>
    <p class="small"><strong>${d.totals.holdings}</strong> holdings · <span class="${d.totals.uncovered ? "e4-flag" : ""}">${d.totals.uncovered} uncovered</span> · <span class="${d.totals.stale ? "e4-flag" : ""}">${d.totals.stale} stale</span> · <span class="${d.totals.noOwner ? "e4-flag" : ""}">${d.totals.noOwner ?? 0} without an owner</span>. <span class="muted">${esc(d.note)}</span></p>
    ${d.rows.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th class="left">Holding</th><th class="left">Sector</th><th class="left">Owner</th>${d.members.map((m) => `<th>${esc(m.name)}</th>`).join("")}<th class="left">Last reviewed</th></tr></thead><tbody>
      ${d.rows.map((r) => `<tr class="${r.uncovered ? "e4-cov-bad" : r.stale ? "e4-cov-stale" : ""}"><th scope="row" class="left"><a class="symbol-cell" href="#/research/${encodeURIComponent(r.symbol)}">${esc(r.symbol)}</a>${r.name ? `<div class="muted small">${esc(r.name)}</div>` : ""}</th><td class="left">${esc(r.sector)}</td>
        <td class="left">${canAssign ? `<select data-owner="${esc(r.symbol)}" aria-label="Coverage owner for ${esc(r.symbol)}"><option value="">No owner</option>${d.members.map((m) => `<option value="${m.id}" ${r.owner?.memberId === m.id ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select>` : r.owner ? esc(r.owner.name) : `<span class="muted">No owner</span>`}</td>
        ${d.members.map((m) => { const c = r.coverers.find((x) => x.memberId === m.id); const mineCell = me && (me.id === m.id || me.isAdmin);
          return `<td>${c ? `✓ <span class="muted small">${day(c.lastReviewed)}</span>` : DASH}${mineCell ? ` <button type="button" class="btn btn-ghost btn-sm no-print" data-cov="${esc(r.symbol)}" data-m="${m.id}" data-on="${c ? 0 : 1}">${c ? "Drop" : "Cover"}</button>` : ""}</td>`; }).join("")}
        <td class="left">${r.lastReviewed ? `${day(r.lastReviewed)} <span class="muted small">(${r.ageDays} d)</span>` : "never"}${r.reviewedBy ? ` <span class="muted small">by ${esc(r.reviewedBy)}</span>` : ""}${r.uncovered ? ` <span class="e4-flag">uncovered</span>` : r.stale ? ` <span class="e4-flag">stale</span>` : ""}
          ${me ? `<div><button type="button" class="btn btn-ghost btn-sm no-print" data-mark="${esc(r.symbol)}">Mark reviewed</button></div>` : ""}</td></tr>`).join("")}</tbody></table></div>
      <h3>By sector</h3><table class="data-table"><thead><tr><th class="left">Sector</th><th class="num">Holdings</th><th class="num">Uncovered</th><th class="num">Stale</th><th class="left">Covered by</th></tr></thead><tbody>${d.sectors.map((s) => `<tr><td class="left">${esc(s.sector)}</td><td class="num">${s.holdings}</td><td class="num">${s.uncovered}</td><td class="num">${s.stale}</td><td class="left">${esc(s.members.join(", ") || DASH)}</td></tr>`).join("")}</tbody></table>`
      : emptyState({ icon: "doc", title: covLens ? "Nothing in your sectors" : "No holdings", body: covLens ? "No holding sits in the sectors you picked. Turn the My sector filter off to see them all." : "The matrix lists the fund's holdings, so it fills in once there are positions." })}</div>`;
  const act = async (fn) => { try { await fn(); reload(); } catch (err) { toast(err.message, { type: "error" }); } };
  container.querySelector("#covLens")?.addEventListener("click", () => { covLens = !covLens; reload(); });
  container.querySelectorAll("[data-cov]").forEach((b) => b.addEventListener("click", () => act(() => api("/api/coverage", { method: "PUT", body: { symbol: b.dataset.cov, memberId: Number(b.dataset.m), covered: b.dataset.on === "1" } }))));
  container.querySelectorAll("[data-mark]").forEach((b) => b.addEventListener("click", () => act(async () => { await api("/api/coverage/mark-reviewed", { method: "POST", body: { symbol: b.dataset.mark } }); toast(`${b.dataset.mark} marked reviewed.`, { type: "success" }); })));
  container.querySelectorAll("[data-owner]").forEach((sel) => sel.addEventListener("change", () => act(() => api("/api/coverage/owner", { method: "PUT", body: { symbol: sel.dataset.owner, memberId: sel.value ? Number(sel.value) : null } }))));
}

// ---------- Decision journal ----------
async function journal(container, href, reload) {
  const d = await api("/api/journal");
  const pctv = (v) => (Number.isFinite(v) ? fmtRatio(v) : DASH);
  const resHtml = (r) => !r.available ? `<span class="muted small">${esc(r.reason)}</span>` : `${r.label}: <strong>${pctv(r.decisionReturn)}</strong> ${r.right ? "(right so far)" : "(wrong so far)"}${r.vsExpectedPts != null ? ` <span class="muted small">${r.vsExpectedPts >= 0 ? "+" : ""}${r.vsExpectedPts.toFixed(1)} pts vs expected</span>` : ""}`;
  const missing = [...d.missing.trades.map((t) => ({ k: "trade", id: t.id, label: `${t.date} ${t.type} ${t.symbol} @ ${t.price}` })), ...d.missing.votes.map((p) => ({ k: "vote", id: p.id, label: `Pitch ${p.status}: ${p.symbol} ${p.direction}${p.title ? ` — ${p.title}` : ""}` }))];
  container.innerHTML = head(href) + pageHead("Decision journal", "Write down what you expect when you trade or vote, and when to look back. The result uses today's price against the price at the decision.") + `<div class="e4-wrap">
    ${can("member") && missing.length ? `<form class="e4-form" id="jForm"><label>Decision <select name="ref" required>${missing.map((m) => `<option value="${m.k}:${m.id}">${esc(m.label)}</option>`).join("")}</select></label>
      <label>Expected outcome <input name="expectedOutcome" maxlength="2000" required style="min-width:18rem" placeholder="What should happen, and why" /></label>
      <label>Expected return % <input type="number" step="0.1" name="expectedReturnPct" style="width:6rem" /></label>
      <label>Review on <input type="date" name="reviewDate" required /></label><button class="btn btn-primary btn-sm">Add to journal</button></form>` : `<p class="muted small">${can("member") ? "Every executed trade and decided pitch already has an entry." : "Sign in to add entries."}</p>`}
    <section class="panel"><h3>Entries</h3>${d.entries.length ? `<table class="data-table"><thead><tr><th class="left">Decision</th><th class="left">Expected</th><th class="left">Review</th><th class="left">What happened</th><th class="left">By</th><th></th></tr></thead><tbody>
      ${d.entries.map((e) => `<tr><td class="left">${day(e.decided_on)} ${esc(e.direction)} <a href="#/research/${encodeURIComponent(e.symbol)}">${esc(e.symbol)}</a>${e.pitch_id ? ` <a class="small" href="#/pitches/${e.pitch_id}">pitch</a>` : ""}<div class="muted small">${e.kind === "vote" ? "Vote" : e.kind === "review" ? "Review" : "Trade"}${e.price_at_decision ? ` at ${e.price_at_decision} (${esc(e.price_source)})` : ""}</div></td>
        <td class="left">${esc(e.expected_outcome)}${e.expected_return_pct != null ? ` <span class="muted small">(${e.expected_return_pct}%)</span>` : ""}</td>
        <td class="left">${day(e.review_date)}${e.result.reviewDue ? ` <span class="e4-flag small">due</span>` : ""}</td><td class="left">${resHtml(e.result)}${e.review_note ? `<div class="small">${esc(e.review_note)}</div>` : ""}</td><td class="left">${esc(e.member_name)}</td>
        <td>${can("member") && (currentMember()?.isAdmin || currentMember()?.id === e.member_id) ? `<button type="button" class="btn btn-ghost btn-sm" data-note="${e.id}">Note</button> <button type="button" class="btn btn-ghost btn-sm" data-del="${e.id}">Delete</button>` : ""}</td></tr>`).join("")}</tbody></table>
      <p class="muted small">${esc(d.note)}</p>` : emptyState({ icon: "doc", title: "No journal entries yet", body: "Pick an executed trade or a decided pitch above and write down what you expect." })}</section></div>`;
  form(container, "#jForm", async (fd) => {
    const [k, id] = fd.ref.split(":");
    await api("/api/journal", { method: "POST", body: { kind: k, [k === "trade" ? "transactionId" : "pitchId"]: Number(id), expectedOutcome: fd.expectedOutcome, expectedReturnPct: fd.expectedReturnPct, reviewDate: fd.reviewDate } });
    reload();
  });
  container.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", async () => { if (!(await confirmAction({ title: "Delete this entry?", body: "It is removed from the decision journal.", confirmLabel: "Delete", danger: true }))) return; try { await api(`/api/journal/${b.dataset.del}`, { method: "DELETE" }); reload(); } catch (err) { toast(err.message, { type: "error" }); } }));
  container.querySelectorAll("[data-note]").forEach((b) => b.addEventListener("click", async () => { const n = await promptAction({ title: "Review note", label: "What did you learn?", confirmLabel: "Save note", multiline: true, maxLength: 1000 }); if (n == null) return; try { await api(`/api/journal/${b.dataset.note}`, { method: "PUT", body: { reviewNote: n } }); reload(); } catch (err) { toast(err.message, { type: "error" }); } }));
}
