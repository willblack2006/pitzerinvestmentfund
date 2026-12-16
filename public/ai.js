// AI across the app: the Ask PIF side panel (header button, "a" key, and any [data-ask] button
// anywhere), live progress while an agent works, and the shared answer card with its sources.
// Members with AI access only; everything here is hidden for everyone else.
import { el, esc, api, can, icon, toast, safeUrl, fmtUSD } from "./shared.js";
import { toolLabel, sourceLabel, progressLines, suggestedQuestions, routeSymbol, pageContext } from "./aiFormat.js";

export { toolLabel, sourceLabel, progressLines, pageContext };

export const sourceLink = (u, label = sourceLabel(u)) => !u ? ""
  : u.startsWith("#") ? `<a class="agent-src" href="${esc(u)}">${esc(label)}</a>`
  : `<a class="agent-src" href="${safeUrl(u)}" target="_blank" rel="noopener">${esc(label)}<span class="sr-only"> (opens in a new tab)</span></a>`;

// Run times are stored in UTC ("2026-11-19 02:14:27"); show them in the member's own time zone.
export function localTime(utc, { date = true } = {}) {
  const d = new Date(`${String(utc || "").replace(" ", "T")}Z`);
  if (Number.isNaN(d.getTime())) return String(utc || "");
  return d.toLocaleString("en-US", date ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric" });
}

// ---- Feedback buttons (shared by every AI card) ----

export function feedbackButtons(runId, fb = {}) {
  const btn = (v, label) => `<button type="button" class="btn btn-ghost btn-sm" data-feedback="${v}" data-run="${runId}" aria-pressed="${fb.mine === v}">${label}${fb[v] ? ` <span class="muted">${fb[v]}</span>` : ""}</button>`;
  return `<span class="agent-feedback" role="group" aria-label="Was this useful?">${btn("useful", "Useful")}${btn("not_useful", "Not useful")}${btn("wrong", "Wrong")}</span>`;
}

export function bindFeedback(container) {
  if (!container || container.dataset.feedbackBound) return;
  container.dataset.feedbackBound = "1";
  container.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-feedback]");
    if (!b) return;
    try {
      const fb = await api(`/api/agents/runs/${b.dataset.run}/feedback`, { method: "POST", body: JSON.stringify({ verdict: b.dataset.feedback }) });
      b.closest(".agent-feedback").outerHTML = feedbackButtons(b.dataset.run, fb);
      toast("Thanks, noted.", { type: "success" });
    } catch (err) { toast(err.message, { type: "error" }); }
  });
}

// ---- The answer card (Ask PIF) ----

// [1], [2] in the text become links to the numbered source under the answer (only when that source exists).
function answerBody(text, claimCount = 0) {
  const cite = (t) => t.replace(/\[(\d{1,2})\]/g, (m, n) => (Number(n) >= 1 && Number(n) <= claimCount ? `<button type="button" class="agent-cite" data-cite="${n}" aria-label="Source ${n}">${n}</button>` : m));
  return String(text || "").split(/\n{2,}/).map((para) => /^\s*- /m.test(para)
    ? `<ul>${para.split(/\n/).filter(Boolean).map((l) => `<li>${cite(esc(l.replace(/^\s*- /, "")))}</li>`).join("")}</ul>`
    : `<p>${cite(esc(para))}</p>`).join("");
}

// Tickers an answer is about: the ones its tools looked up or its sources point at, that also appear in the answer text.
export function tickersOf(o) {
  const found = new Set();
  for (const t of o?.toolsUsed || []) {
    const a = t.args || {};
    for (const v of [a.symbol, a.ticker, ...(Array.isArray(a.symbols) ? a.symbols : [])]) if (typeof v === "string" && /^[A-Za-z][A-Za-z0-9.\-]{0,11}$/.test(v)) found.add(v.toUpperCase());
  }
  for (const c of o?.claims || []) { const m = /^#\/research\/([A-Za-z0-9.\-]{1,12})/.exec(c.source_url || ""); if (m) found.add(m[1].toUpperCase()); }
  const text = `${o?.answer || ""}`;
  return [...found].filter((sym) => new RegExp(`(^|[^A-Za-z0-9])${sym.replace(/[.\-]/g, "\\$&")}([^A-Za-z0-9]|$)`).test(text)).slice(0, 3);
}

// Quick actions for tickers an answer names: open research, start a pitch, and the row menu (add to list...).
export function quickActionsHtml(o, runId) {
  if (!can("member")) return "";
  const syms = tickersOf(o);
  if (!syms.length) return "";
  return `<div class="agent-quick" aria-label="Quick actions"><span class="small muted">Do something with</span>${syms.map((t) => `<span class="agent-quick-row"><strong>${esc(t)}</strong>
    <a class="btn btn-ghost btn-sm" href="#/research/${encodeURIComponent(t)}">Open research</a>
    <a class="btn btn-ghost btn-sm" href="#/pitches/new/${encodeURIComponent(t)}${runId ? `?from=ask&ref=${encodeURIComponent(runId)}` : ""}">Start a pitch</a>
    <button type="button" class="btn btn-ghost btn-sm" data-quick-menu="${esc(t)}" aria-haspopup="menu">Add to list…</button></span>`).join("")}</div>`;
}

// approval: undefined = unknown (a fresh turn), null = nothing waiting, else { status, title }.
export function answerCard(o, runId, { feedback, compact = false, fresh = false, costUsd = null, approval } = {}) {
  if (!o) return "";
  const claims = o.claims || [];
  const quotes = claims.filter((c) => c.quote);
  const verified = quotes.filter((c) => c.verified).length;
  const unsourced = claims.filter((c) => !c.sourced).length;
  const nums = o.unbackedNumbers || [];
  const checks = [
    claims.length ? `<span class="badge">${claims.length} source${claims.length === 1 ? "" : "s"}</span>` : `<span class="badge badge-warn">No sources given</span>`,
    quotes.length ? `<span class="badge ${verified === quotes.length ? "badge-owned" : "badge-warn"}">${verified} of ${quotes.length} quote${quotes.length === 1 ? "" : "s"} verified</span>` : "",
    unsourced ? `<span class="badge badge-warn">${unsourced} source${unsourced === 1 ? "" : "s"} not read</span>` : "",
    nums.length ? `<span class="badge badge-warn">${nums.length} number${nums.length === 1 ? "" : "s"} to check</span>` : "",
    o.selfChecked && !nums.length ? `<span class="badge" title="The agent re-checked its numbers against the data once before answering.">Numbers re-checked</span>` : "",
  ].join("");
  const claimLi = (c, i) => `<li data-src="${i + 1}"><span class="agent-src-n" aria-hidden="true">${i + 1}</span><div>
      <p>${esc(c.text)} ${sourceLink(c.source_url)}${c.sourced ? "" : ` <span class="badge badge-warn" title="The agent named this source but never opened it in this run.">not read</span>`}</p>
      ${c.quote ? `<blockquote>“${esc(c.quote)}” ${c.verified ? `<span class="badge badge-owned" title="Found word for word in the source">Verified quote</span>${c.repaired ? ` <span class="badge" title="The agent paraphrased; this is the exact filing sentence it matched.">Matched to filing text</span>` : ""}` : `<span class="badge badge-warn" title="Not found in the source. Check it before relying on it.">Quote not found</span>`}</blockquote>` : ""}
    </div></li>`;
  const tools = (o.toolsUsed || []);
  return `<article class="panel agent-answer${compact ? " is-compact" : ""}${fresh ? " is-new" : ""}" data-run="${runId}">
    <p class="agent-q">${icon("chat", { size: 14 })}<span>${esc(o.question)}</span></p>
    ${o.status === "insufficient" ? `<p class="notice small agent-insufficient"><strong>Not enough data.</strong> ${esc((o.missing || [])[0] || "Nothing the app holds backs this answer.")} Treat the text below as a gap report, not an answer.</p>` : ""}
    <div class="agent-answer-text">${answerBody(o.answer, claims.length)}</div>
    <div class="agent-checks" aria-label="Checks on this answer">${checks}</div>
    ${claims.length ? `<div class="agent-sources"><p class="pf-sub">Where this comes from</p>
      <ol class="agent-src-list">${claims.slice(0, 4).map(claimLi).join("")}</ol>
      ${claims.length > 4 ? `<details><summary class="small">${claims.length - 4} more</summary><ol class="agent-src-list" start="5">${claims.slice(4).map((c, i) => claimLi(c, i + 4)).join("")}</ol></details>` : ""}</div>` : ""}
    ${nums.length ? `<p class="notice small">These numbers didn't match anything the agent looked up, so check them before using them: ${nums.map((n) => `<strong>${esc(n)}</strong>`).join(", ")}</p>` : ""}
    ${tools.length ? `<details class="agent-looked"><summary class="small">Looked at ${tools.length} thing${tools.length === 1 ? "" : "s"}</summary>
      <ul class="chip-list">${tools.map((t) => `<li class="chip${t.ok === false ? " is-bad" : ""}">${t.source_url ? `<a href="${t.source_url.startsWith("#") ? esc(t.source_url) : safeUrl(t.source_url)}">${esc(toolLabel(t.name, t.args))}</a>` : esc(toolLabel(t.name, t.args))}${t.ok === false ? " (failed)" : ""}</li>`).join("")}</ul></details>` : ""}
    ${o.followUps?.length ? `<div class="agent-followups"><span class="small muted">Ask next</span>${o.followUps.map((q) => `<button type="button" class="btn btn-ghost btn-sm agent-chip" data-ask="${esc(q)}">${esc(q)}</button>`).join("")}</div>` : ""}
    <footer class="agent-brief-foot"><span class="muted small">AI-written research aid, not advice. <a href="#/agents/runs/${runId}">How it was made</a> · <button type="button" class="btn-link small" data-copy-answer data-run-id="${Number(runId) || ""}">Copy with sources</button> · <a class="small" href="/api/agents/runs/${Number(runId)}/export.md?download=1" download>Export as Markdown</a>${o.question ? ` · <button type="button" class="btn-link small" data-ask="${esc(o.question)}">Re-run on fresh data</button>` : ""}</span>${feedbackButtons(runId, feedback)}</footer>
    <p class="muted small agent-meta">${costUsd != null ? `Cost ${esc(fmtUSD(costUsd))}` : ""}${costUsd != null && approval !== undefined ? " · " : ""}${approval === undefined ? "" : approval ? `<a href="#/agents/approvals">${approval.status === "pending" ? "Waiting for approval" : approval.status === "approved" ? "Approved" : "Rejected"}${approval.title ? `: ${esc(approval.title)}` : ""}</a>` : "No approval needed"}</p>
    ${quickActionsHtml(o, runId)}
  </article>`;
}

// [n] marks in an answer jump to (and briefly highlight) the numbered source under it.
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-cite]");
  if (!b) return;
  const li = b.closest(".agent-answer")?.querySelector(`[data-src="${b.dataset.cite}"]`);
  if (!li) return;
  li.closest("details")?.setAttribute("open", "");
  li.scrollIntoView({ block: "center", behavior: "smooth" });
  li.classList.add("is-cited");
  setTimeout(() => li.classList.remove("is-cited"), 1600);
});

// Copy an answer as Markdown with its source links (for chat, notes or a pitch).
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-copy-answer]");
  if (!b) return;
  const card = b.closest(".agent-answer");
  let text = "";
  try {
    const id = Number(b.dataset.runId);
    if (id) text = await (await fetch(`/api/agents/runs/${id}/export.md`, { credentials: "same-origin" })).text();
  } catch { /* fall back to the page text */ }
  if (!text || text.startsWith("{")) text = [card.querySelector(".agent-q")?.innerText, card.querySelector(".agent-answer-text")?.innerText,
    ...[...card.querySelectorAll(".agent-src-list li")].map((li, i) => `[${i + 1}] ${li.innerText.replace(/^\d+\s*/, "").trim()}`)].filter(Boolean).join("\n\n");
  try { await navigator.clipboard.writeText(text); toast("Answer copied with its sources.", { type: "success" }); } catch { toast("Couldn't copy here. Select the text instead.", { type: "error" }); }
});

// Ticker quick actions under an answer: the same row menu as tables.
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-quick-menu]");
  if (!b) return;
  const { openRowMenu } = await import("./interact.js");
  openRowMenu(b, b.dataset.quickMenu);
});

// Stop button on a working run (Ask progress box, run cards, run views).
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-stop-run]");
  if (!b || b.disabled) return;
  b.disabled = true; b.textContent = "Stopping…";
  try { await api(`/api/agents/runs/${Number(b.dataset.stopRun)}/cancel`, { method: "POST" }); }
  catch (err) { toast(err.message || "Couldn't stop it.", { type: "error" }); b.disabled = false; b.textContent = "Stop"; }
});
export const stopButton = (runId) => (runId ? `<button type="button" class="btn btn-ghost btn-sm agent-stop" data-stop-run="${Number(runId)}">${icon("x", { size: 14 })} Stop</button>` : "");

// ---- Live progress while an agent works ----

export function progressHtml({ steps = [], intro = "Starting", elapsed = 0, expect = "", runId = null } = {}) {
  const lines = progressLines(steps);
  const lastModel = [...steps].reverse().find((s) => s.kind === "model");
  const next = !steps.length ? intro
    : lastModel?.toolCalls?.length && steps[steps.length - 1].kind === "model" ? `Looking up ${lastModel.toolCalls.map((n) => toolLabel(n)).join(", ")}`
    : steps[steps.length - 1].kind === "tool" || steps[steps.length - 1].kind === "source" ? "Reading what it found"
    : "Checking sources and numbers";
  // Only the latest few steps stay visible; the rest fold into a count so the list never grows into a wall.
  const SHOW = 3, hidden = Math.max(0, lines.length - SHOW);
  const line = (l) => `<li class="${l.bad ? "is-bad" : "is-done"}">${icon(l.bad ? "x" : "check", { size: 14 })}<span>${esc(l.text)}</span></li>`;
  const time = elapsed >= 3 ? `${elapsed}s` : "";
  return `<div class="agent-progress" role="status" aria-live="polite">
    <ol class="agent-progress-list">
      ${hidden ? `<li class="is-done is-earlier"><span class="agent-progress-more">${hidden} earlier step${hidden === 1 ? "" : "s"} done</span></li>` : ""}
      ${lines.slice(-SHOW).map(line).join("")}
      <li class="is-now"><span class="agent-pulse" aria-hidden="true"></span><span>${esc(next)}…</span></li>
    </ol>
    <div class="agent-shimmer" aria-hidden="true"></div>
    <p class="muted small agent-progress-meta">${time}${expect ? `${time ? " · " : ""}${esc(expect)}` : ""}</p>
    ${stopButton(runId)}
  </div>`;
}

// Runs `promise` (a POST that starts an agent) while showing its steps in `box`. Returns the
// promise's result. `workflow` / `symbol` pick out which run_started event is this request's.
export async function withProgress(box, promise, { workflow, symbol, intro = "Starting", expect = "" } = {}) {
  const started = Date.now();
  let steps = [], stopped = false, es = null, runId = null;
  const paint = () => { if (!stopped && box?.isConnected) box.innerHTML = progressHtml({ steps, intro, expect, runId, elapsed: Math.round((Date.now() - started) / 1000) }); };
  paint();
  // The server announces the run the moment it starts (run_started, sent only to this member);
  // from then on its steps arrive on the run's own stream. No polling.
  const sym = symbol ? String(symbol).toUpperCase() : null;
  const onLive = (e) => {
    if (e.detail?.type !== "run_started" || es || stopped) return;
    const d = e.detail.data || {};
    if ((workflow && d.workflow !== workflow) || (sym && String(d.symbol || "").toUpperCase() !== sym)) return;
    runId = Number(d.runId); paint();
    es = new EventSource(`/api/agents/runs/${Number(d.runId)}/stream`);
    es.addEventListener("run", (m) => {
      let ev; try { ev = JSON.parse(m.data); } catch { return; }
      if (ev.type === "step" && ev.step) { steps = [...steps, ev.step]; paint(); }
      if (ev.type === "done" || ev.type === "error") es.close();
    });
    es.onerror = () => es?.close(); // progress is optional; the POST still returns the answer
  };
  window.addEventListener("pif:live", onLive);
  const clock = setInterval(paint, 1000); // redraws the elapsed time only
  try { return await promise; } finally { stopped = true; clearInterval(clock); es?.close(); window.removeEventListener("pif:live", onLive); }
}

// An AI error with the next step a member can take.
export function aiErrorHtml(err) {
  const msg = esc(err?.message || "That didn't work. Please try again in a moment.");
  const run = err?.runId ? ` <a href="#/agents/runs/${err.runId}">What happened</a>` : "";
  if (err?.code === "ai_off") return `<p class="notice small" role="alert">${msg}</p>`;
  if (err?.code === "cancelled") return `<p class="notice small" role="status">Stopped.${err.costUsd ? ` ${esc(fmtUSD(err.costUsd))} was spent before it stopped.` : ""}</p>`;
  if (err?.code === "ai_member_cap" || err?.code === "ai_month_cap") return `<p class="notice small" role="alert">${msg} <a href="#/agents/activity">See AI spending</a></p>`;
  if (err?.code === "ai_required") return `<p class="notice small" role="alert">${msg}</p>`;
  return `<p class="error small" role="alert">${msg}${run}</p>`;
}

// ---- Suggested questions for where the member is ----

export const suggestionsFor = (symbol) => suggestedQuestions({ symbol, hash: location.hash });

// A row of question buttons; clicking one opens Ask PIF and asks it.
export function askChips(questions, { label = "Ask PIF" } = {}) {
  if (!can("ai") || !questions?.length) return "";
  return `<div class="agent-followups ask-chips"><span class="small muted">${esc(label)}</span>${questions.map((q) => `<button type="button" class="btn btn-ghost btn-sm agent-chip" data-ask="${esc(q)}">${esc(q)}</button>`).join("")}</div>`;
}

// ---- Ask PIF side panel ----
// The conversation itself lives in askConversation.js (shared with Agents → Ask): stored threads,
// follow-ups that remember the conversation, live steps and answer text, @agent, sharing.

let panel = null;
let convo = null;   // the mounted conversation (askConversation.mountConversation)
let showingHistory = false;

function panelHtml() {
  return `<div class="ask">
    <header class="chat-head ask-head"><div class="ask-head-title"><h2 id="askTitle"><span id="askTitleText">Ask PIF (AI)</span></h2><span class="ask-context hidden" id="askContext"></span></div>
      <div class="ask-head-actions">
        <button type="button" class="icon-btn" id="askHistory" aria-pressed="false" aria-label="Past conversations" title="Past conversations">${icon("inbox", { size: 18 })}</button>
        <button type="button" class="icon-btn hidden" id="askShare" aria-label="Share with the team" title="Share with the team">${icon("users", { size: 18 })}</button>
        <button type="button" class="icon-btn hidden" id="askNew" aria-label="New conversation" title="New conversation">${icon("plus", { size: 18 })}</button>
        <a class="btn btn-ghost btn-sm" id="askFull" href="#/agents/ask" title="Open the full page, with your conversation history">${icon("maximize", { size: 16 })} Open full page</a>
        <button type="button" class="icon-btn" id="askClose" aria-label="Close Ask PIF (AI)">${icon("x")}</button></div></header>
    <div class="ask-history hidden" id="askHistoryList" aria-label="Past conversations"></div>
    <div class="ask-body" id="askBody"></div>
  </div>`;
}

function syncHead(st) {
  if (!panel) return;
  const t = st?.thread;
  panel.querySelector("#askTitleText").textContent = t?.title ? t.title : "Ask PIF (AI)";
  panel.querySelector("#askNew").classList.toggle("hidden", !st?.turns.length || st.busy);
  const share = panel.querySelector("#askShare");
  share.classList.toggle("hidden", !(t && t.mine) || st.busy);
  share.setAttribute("aria-pressed", String(t?.visibility === "team"));
  share.title = t?.visibility === "team" ? "Shared with the team (click to make private)" : "Share with the team";
  panel.querySelector("#askFull").setAttribute("href", t ? `#/agents/ask?thread=${t.id}` : "#/agents/ask");
  // What the panel already knows about: the ticker of the page behind it.
  const sym = routeSymbol(location.hash), ctx = panel.querySelector("#askContext");
  ctx.textContent = sym ? `On ${sym}` : "";
  ctx.classList.toggle("hidden", !sym || !!st?.turns?.length);
}

async function toggleHistory(force) {
  showingHistory = force ?? !showingHistory;
  const box = panel.querySelector("#askHistoryList");
  panel.querySelector("#askHistory").setAttribute("aria-pressed", String(showingHistory));
  box.classList.toggle("hidden", !showingHistory);
  panel.querySelector("#askBody").classList.toggle("hidden", showingHistory);
  if (!showingHistory) return;
  const { threadList, threadListHtml } = await import("./askConversation.js");
  box.innerHTML = `<p class="muted small">Loading…</p>`;
  const [mine, team] = await Promise.all([threadList("mine", { limit: 20 }), threadList("team", { limit: 10 })]);
  const teamOnly = (team || []).filter((t) => !t.mine);
  box.innerHTML = `<p class="pf-sub">Your conversations</p>${mine == null ? `<p class="muted small">Couldn't load them.</p>` : threadListHtml(mine, { activeId: convo?.state.thread?.id })}
    ${teamOnly.length ? `<p class="pf-sub">Shared by the team</p>${threadListHtml(teamOnly)}` : ""}
    <p class="small"><a href="#/agents/ask">All conversations →</a></p>`;
}

export async function ask(question) {
  if (!panel) await openAsk();
  toggleHistory(false);
  return convo?.ask(question);
}

function closeAsk() {
  panel?.close();
  el("askBtn")?.focus();
}

export async function openAsk({ question = "", autoSubmit = false, threadId = null } = {}) {
  if (!can("ai")) return;
  if (!panel) {
    panel = document.createElement("dialog");
    panel.className = "chat-panel ask-panel";
    panel.setAttribute("aria-labelledby", "askTitle");
    panel.innerHTML = panelHtml();
    document.body.append(panel);
    const { mountConversation } = await import("./askConversation.js");
    convo = mountConversation(panel.querySelector("#askBody"), { compact: true, onChange: syncHead });
    panel.addEventListener("keydown", (e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); closeAsk(); } });
    panel.querySelector("#askClose").addEventListener("click", closeAsk);
    panel.querySelector("#askNew").addEventListener("click", () => { toggleHistory(false); convo.reset(); });
    panel.querySelector("#askHistory").addEventListener("click", () => toggleHistory());
    panel.querySelector("#askShare").addEventListener("click", async () => {
      const t = convo.state.thread;
      if (!t) return;
      try { const { shareThread } = await import("./askConversation.js"); convo.state.thread = await shareThread(t, t.visibility !== "team"); syncHead(convo.state); }
      catch (err) { toast(err.message, { type: "error" }); }
    });
    panel.querySelector("#askHistoryList").addEventListener("click", (e) => {
      const b = e.target.closest("[data-thread]");
      if (!b) return;
      toggleHistory(false);
      convo.load(Number(b.dataset.thread));
    });
    panel.addEventListener("click", (e) => {
      if (e.target.closest("a[href^='#/']") && window.matchMedia("(max-width: 720px)").matches) closeAsk();
    });
  }
  if (!panel.open) panel.show();
  syncHead(convo.state);
  el("chatBtn") && document.querySelector(".chat-panel:not(.ask-panel)[open]")?.close();
  if (threadId) { toggleHistory(false); convo.load(threadId); return; }
  if (question && autoSubmit) { toggleHistory(false); convo.ask(question); }
  else { if (question) { convo.input.value = question; convo.input.dispatchEvent(new Event("input")); } convo.focus(); }
}

export function initAsk() {
  const btn = el("askBtn");
  const sync = () => {
    const on = can("ai");
    btn?.classList.toggle("hidden", !on);
    if (!on) { panel?.close(); convo?.reset(); }
  };
  btn?.addEventListener("click", () => (panel?.open ? closeAsk() : openAsk()));
  window.addEventListener("pif:session-changed", sync);
  sync();
  // Any [data-ask] button anywhere asks that question in the panel (pages can handle it first).
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-ask]");
    if (!b || e.defaultPrevented || !can("ai")) return;
    e.preventDefault();
    openAsk({ question: b.dataset.ask, autoSubmit: true });
  });
  document.addEventListener("click", (e) => { if (e.target.closest("[data-ask-open]") && can("ai")) openAsk(); });
  // "a" opens Ask PIF from anywhere (unless typing).
  document.addEventListener("keydown", (e) => {
    if (e.key !== "a" || e.metaKey || e.ctrlKey || e.altKey || !can("ai")) return;
    if (e.target.closest("input, textarea, select, [contenteditable]") || document.querySelector("dialog[open]:not(.ask-panel)")) return;
    e.preventDefault();
    openAsk();
  });
}

// ---- "From the research agents": latest briefs as a compact list (Research, Today) ----

const TONE_BADGE = { positive: "badge-owned", negative: "badge-danger", mixed: "badge-warn" };
const KIND_LABEL = { filing_flash: "Filing brief", earnings_flash: "Earnings brief", earnings_preview: "Earnings preview", weekly_memo: "Weekly memo",
  macro_brief: "Macro brief", ownership_watch: "Ownership watch", policy_watch: "Policy watch", data_qa: "Data check" };

export function aiPanelHtml({ id, title = "From the research agents", symbol = null } = {}) {
  if (!can("ai")) return "";
  return `<section class="panel ai-panel" aria-labelledby="${id}-h" id="${id}">
    <div class="panel-head"><h3 id="${id}-h">${esc(title)}</h3><a class="small" href="#/agents">All briefs →</a></div>
    <div class="ai-panel-body"><p class="muted small">Loading…</p></div>
    ${askChips(suggestionsFor(symbol).slice(0, symbol ? 3 : 2), { label: symbol ? `Ask about ${symbol}` : "Ask PIF" })}
  </section>`;
}

// Fills an aiPanelHtml() panel with the newest briefs (for one ticker, or fund-wide from the last
// `days` days). Quietly removes itself for members without AI access.
export async function loadAiPanel(id, { symbol = null, limit = 3, days = null } = {}) {
  const node = document.getElementById(id);
  if (!node) return;
  const body = node.querySelector(".ai-panel-body");
  let r;
  try { r = await api(`/api/agents/briefs?limit=${symbol ? limit : 20}${symbol ? `&symbol=${encodeURIComponent(symbol)}` : ""}`); }
  catch (err) { if (err.code === "ai_required" || err.code === "signin_required") node.remove(); else body.innerHTML = `<p class="muted small">Couldn't load briefs: ${esc(err.message)}</p>`; return; }
  const since = days ? Date.now() - days * 864e5 : 0;
  const list = r.briefs.filter((b) => b.brief && (!since || Date.parse(`${b.createdAt.replace(" ", "T")}Z`) >= since)).slice(0, limit);
  body.innerHTML = list.length ? `<ul class="ai-brief-list">${list.map((b) => {
    const o = b.brief;
    const head = o.headline || o.title || KIND_LABEL[b.workflow] || "Brief";
    return `<li><a href="#/agents/runs/${b.runId}" class="ai-brief-link"><span class="ai-brief-meta small muted">${!symbol && b.symbol ? `<strong>${esc(b.symbol)}</strong> · ` : ""}${esc(KIND_LABEL[b.workflow] || b.workflow)} · ${esc(localTime(b.createdAt, { date: false }))}</span>
      <span class="ai-brief-head">${esc(head)}</span></a>${o.tone && TONE_BADGE[o.tone] ? ` <span class="badge ${TONE_BADGE[o.tone]}">${esc(o.tone)}</span>` : ""}</li>`;
  }).join("")}</ul>`
    : `<p class="muted small">${symbol ? `No AI briefs on ${esc(symbol)} yet. Brief any filing from the <a href="#/research/${encodeURIComponent(symbol)}/filings">Filings tab</a>.` : "No new briefs this week. Agents write one when a holding files an 8-K, 10-Q or 10-K."}</p>`;
}
