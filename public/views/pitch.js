import { el, esc, api, fmtUSD, fmtPct, signed, toast, confirmAction, currentMember, requestSignIn, icon, skeleton, errorState, can, safeUrl, guardSubmit } from "../shared.js";
import { FIRST_PITCH } from "../learnContent.js";
import { statusPill } from "./pitches.js";
import { withProgress, aiErrorHtml, sourceLink } from "../ai.js";

export const title = (p) => (p.id ? `Pitch #${p.id}` : "New pitch");

const SECTIONS = [
  ["thesis", "Investment thesis", "What does the market misunderstand? Why now?", 6],
  ["variantView", "Variant view", "What does the market expect today (consensus numbers, what's priced in), and why is our view different and better founded?", 3],
  ["catalysts", "Catalysts", "Specific events in the next 6 to 18 months that should close the gap (earnings, launches, buybacks…)", 3],
  ["risks", "Key risks", "What would make this thesis wrong? What would make us sell?", 3],
  ["killCriteria", "Kill criteria", "State and date: \"If by (date) we haven't seen (specific result), we sell or trim.\" Write it now, before we own it.", 3],
  ["valuation", "Valuation", "Multiples vs peers, DCF assumptions, how the target was derived", 3],
];

const BEAR_CHECKLIST = [
  "Checked the balance sheet for debt coming due or covenant risk",
  "Considered what a key competitor could do to undercut this thesis",
  "Checked insider selling and short interest",
  "Considered a recession / multiple-compression scenario, not just a company-specific miss",
  "Identified the single metric that would prove this thesis wrong fastest",
];

function parseChecklist(raw) {
  try { const v = JSON.parse(raw || "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}

function scenarioBar(p, current) {
  const pts = [["Bear", p.bearPrice, "bear"], ["Base", p.basePrice, "base"], ["Bull", p.bullPrice, "bull"]].filter(([, v]) => v);
  if (!pts.length) return "";
  const ref = current || p.priceAtPitch;
  const all = [...pts.map(([, v]) => v), ref].filter(Boolean);
  const lo = Math.min(...all) * 0.95, hi = Math.max(...all) * 1.05;
  const pos = (v) => ((v - lo) / (hi - lo)) * 100;
  return `
    <div class="scenario" role="img" aria-label="${esc(`Scenarios: ${pts.map(([l, v]) => `${l} ${fmtUSD(v)}`).join(", ")}; current price ${ref ? fmtUSD(ref) : "unknown"}.`)}">
      <div class="scn-track">
        ${pts.map(([l, v, cls]) => `<span class="scn-mark scn-${cls}" style="left:${pos(v)}%"><span>${l}<br>${fmtUSD(v)}</span></span>`).join("")}
        ${ref ? `<span class="scn-mark scn-now" style="left:${pos(ref)}%"><span>Now<br>${fmtUSD(ref)}</span></span>` : ""}
      </div>
    </div>
    ${p.bullPrice && p.bearPrice && p.basePrice && ref ? `<p class="small muted">Reward/risk: ${((p.bullPrice - ref) / Math.max(0.01, ref - p.bearPrice)).toFixed(1)}× (upside to bull ÷ downside to bear)</p>` : ""}`;
}

function priceInfoHtml(current, basePrice) {
  if (!current) return `<span class="muted small">Current price unknown: type a ticker or check it on the research page.</span>`;
  const upside = basePrice ? basePrice / current - 1 : null;
  return `<span class="small">Current price: <strong>${fmtUSD(current)}</strong>${upside !== null ? ` · Upside to base case: ${signed(upside * 100, fmtPct(upside * 100), { neutral: true })}` : ""}</span>`;
}

const FIELD_LABEL = { thesis: "Thesis", basePrice: "Base-case target", valuation: "Valuation", risks: "Risks", sizePct: "Proposed size", variantView: "Market view", title: "One-line pitch" };
// Which fields were prefilled and from where, with links back to the evidence.
function prefillPanel(p) {
  const src = p.prefillSources || {};
  const keys = Object.keys(src);
  if (!keys.length && !(p.prefillNotes || []).length) return "";
  return `<section class="panel prefill-panel" id="prefillPanel" aria-labelledby="prefill-h"><h3 id="prefill-h">What was prefilled</h3>
    <ul class="small">${keys.map((k) => `<li><strong>${esc(FIELD_LABEL[k] || k)}</strong> from ${src[k].href ? `<a href="${esc(src[k].href)}">${esc(src[k].label)}</a>` : esc(src[k].label)}</li>`).join("")}</ul>
    ${(p.prefillNotes || []).map((n) => `<p class="muted small">${esc(n)}</p>`).join("")}
    ${(p.prefillLinks || []).length ? `<p class="small">Evidence: ${p.prefillLinks.map((l) => `<a href="${esc(l.href)}">${esc(l.label)}</a>`).join(" · ")}</p>` : ""}</section>`;
}

function editor(p, isNew, current) {
  const field = ([key, label, hint, rows]) => `
    <label class="field-block">${label}
      <textarea name="${key}" rows="${rows}" placeholder="${esc(hint)}">${esc(p[key] || "")}</textarea>
    </label>`;
  return `
    <form id="pitchForm" class="pitch-form" novalidate>
      ${isNew ? `<details class="explainer small first-pitch"><summary>First pitch? A six-step guide</summary>
        <ol class="first-pitch-list">${FIRST_PITCH.map(([t, d]) => `<li><strong>${esc(t)}.</strong> ${esc(d)}</li>`).join("")}</ol>
        <p class="muted">A draft doesn't open voting until you decide it is ready. More in <a href="#/learn">Start here</a>.</p></details>` : ""}
      ${can("ai") ? `<div class="agent-primer"><button type="button" class="btn btn-ghost btn-sm" id="primerBtn">Draft empty sections with AI</button><span class="muted small" id="primerNote">Fills only empty sections from the app's data, marked as an AI draft for you to rewrite.</span></div>` : ""}
      <div class="form-row">
        <label>Ticker <input name="symbol" data-ticker value="${esc(p.symbol || "")}" required maxlength="10" autocapitalize="characters" ${isNew ? "" : "readonly"} /></label>
        <label>Recommendation
          <select name="direction">${["buy", "add", "trim", "sell"].map((d) => `<option value="${d}" ${p.direction === d ? "selected" : ""}>${d[0].toUpperCase() + d.slice(1)}</option>`).join("")}</select>
        </label>
        <label>Proposed size (% of fund) <input name="sizePct" type="number" step="0.5" min="0" value="${p.sizePct ?? ""}" inputmode="decimal" /></label>
      </div>
      <div class="form-row">
        <label>Confidence (%) <input name="confidencePct" type="number" step="1" min="0" max="100" value="${p.confidencePct ?? ""}" inputmode="decimal" placeholder="e.g. 65" /></label>
        <label>Time horizon (months) <input name="horizonMonths" type="number" step="1" min="1" value="${p.horizonMonths ?? ""}" inputmode="numeric" placeholder="e.g. 12" /></label>
      </div>
      <p class="muted small">Confidence and horizon feed the fund's <a href="#/track-record">track record</a>: how often calls at a given confidence level actually play out.</p>
      <div id="sizingHelper"></div>
      <label class="field-block">One-line pitch <input name="title" value="${esc(p.title || "")}" maxlength="140" placeholder="e.g. Margin expansion the market isn't pricing in" /></label>
      ${SECTIONS.map(field).join("")}
      <fieldset class="scenarios">
        <legend>Price targets <span id="horizonLabel">${p.horizonMonths ? `(${p.horizonMonths}-month)` : "(set a time horizon above)"}</span></legend>
        <p id="pitchPriceInfo">${priceInfoHtml(current, p.basePrice)}</p>
        <div class="form-row">
          <label>Bear case ($) <input name="bearPrice" type="number" step="any" min="0" value="${p.bearPrice ?? ""}" inputmode="decimal" /></label>
          <label>Base case ($) <span class="req" aria-hidden="true">*</span><input name="basePrice" type="number" step="any" min="0" value="${p.basePrice ?? ""}" inputmode="decimal" /></label>
          <label>Bull case ($) <input name="bullPrice" type="number" step="any" min="0" value="${p.bullPrice ?? ""}" inputmode="decimal" /></label>
        </div>
        <div class="form-row form-row-3">
          <label>Bear scenario <textarea name="bearCase" rows="2">${esc(p.bearCase || "")}</textarea></label>
          <label>Base scenario <textarea name="baseCase" rows="2">${esc(p.baseCase || "")}</textarea></label>
          <label>Bull scenario <textarea name="bullCase" rows="2">${esc(p.bullCase || "")}</textarea></label>
        </div>
      </fieldset>
      <label class="field-block">Pre-mortem <span class="req" aria-hidden="true">*</span>
        <textarea name="preMortem" rows="3" placeholder="It's a year from now and this position lost 40%. Write the post-mortem: what happened?">${esc(p.preMortem || "")}</textarea>
      </label>
      <p class="muted small">Required before the pitch can go to a vote.</p>
      <fieldset class="bear-checklist">
        <legend>Bear-case checklist</legend>
        ${BEAR_CHECKLIST.map((label, i) => {
          const checked = parseChecklist(p.bearChecklist).includes(i);
          return `<label class="check"><input type="checkbox" name="bearChecklistItem" value="${i}" ${checked ? "checked" : ""} /> ${esc(label)}</label>`;
        }).join("")}
        <input type="hidden" name="bearChecklist" value="${esc(p.bearChecklist || "[]")}" />
      </fieldset>
      <div class="dialog-actions">
        ${isNew ? `<a class="btn btn-ghost" href="#/pitches">Cancel</a>` : `<button type="button" class="btn btn-ghost" id="cancelEdit">Cancel</button>`}
        <button class="btn btn-primary">${isNew ? "Save draft" : "Save changes"}</button>
      </div>
    </form>`;
}

function readView(p) {
  const blocks = SECTIONS.filter(([k]) => p[k]?.trim()).map(([k, label]) => `<section class="pitch-section"><h3>${label}</h3><div class="prose">${esc(p[k])}</div></section>`).join("");
  const cases = [["Bear", p.bearCase, p.bearPrice], ["Base", p.baseCase, p.basePrice], ["Bull", p.bullCase, p.bullPrice]].filter(([, t, v]) => t?.trim() || v);
  const checklist = parseChecklist(p.bearChecklist);
  const rd = p.status === "draft" && p.readiness && !p.readiness.ready
    ? `<section class="pitch-section notice" role="note"><h3>Before this can go to a vote</h3><ul class="link-list small">${p.readiness.items.map((i) => `<li>${i.done ? "✓" : i.required ? "○ <strong>Needed:</strong>" : "○ Suggested:"} ${esc(i.label)}</li>`).join("")}</ul></section>` : "";
  const rv = p.review;
  const STATE = { hit: ["Base target reached", "tone-good"], on_track: ["On track", "tone-good"], behind: ["Behind schedule", "tone-warn"], missed: ["Horizon passed without reaching the target", "tone-bad"], unknown: ["Not enough data yet", "muted"] };
  const rvHtml = rv ? `<section class="pitch-section notice" role="note"><h3>How this call is going</h3>
      <p class="small"><strong class="${STATE[rv.state][1]}">${STATE[rv.state][0]}.</strong>
        ${rv.sinceReturn != null ? ` ${fmtPct(rv.sinceReturn * 100)} since the pitch` : ""}${rv.progressPct != null ? `, ${Math.round(rv.progressPct)}% of the way to the base target` : ""}${rv.horizonDate ? `. Horizon ${esc(rv.horizonDate)} (${rv.daysLeft >= 0 ? `${rv.daysLeft} days left` : `${-rv.daysLeft} days ago`})` : ""}.</p>
      ${rv.tripped.length ? `<p class="small tone-bad">Tripped: ${rv.tripped.map(esc).join("; ")}. Decide whether to trim, sell or re-arm on the <a href="#/research/${encodeURIComponent(p.symbol)}/thesis">thesis tab</a>.</p>` : ""}
      <p class="small muted">Compare with what was written down: the pre-mortem and kill criteria below. ${p.status === "executed" ? "Exit tripwires for this pitch were set up on the thesis tab when it was executed." : ""}</p></section>` : "";
  return `${rd}${rvHtml}${blocks || `<p class="muted">No write-up yet.</p>`}
    ${cases.length ? `<section class="pitch-section"><h3>Scenarios</h3><div class="case-grid">${cases.map(([l, t, v]) => `<div class="case case-${l.toLowerCase()}"><strong>${l}${v ? ` · ${fmtUSD(v)}` : ""}</strong><p class="small">${esc(t || "")}</p></div>`).join("")}</div></section>` : ""}
    ${p.preMortem?.trim() ? `<section class="pitch-section"><h3>Pre-mortem</h3><p class="prose">${esc(p.preMortem)}</p></section>` : ""}
    ${checklist.length ? `<section class="pitch-section"><h3>Bear-case checklist</h3><ul class="link-list small">${BEAR_CHECKLIST.map((label, i) => checklist.includes(i) ? `<li>✓ ${esc(label)}</li>` : "").join("")}</ul></section>` : ""}`;
}

function votePanel(p) {
  const t = p.tally;
  const member = currentMember();
  const mine = member && t.votes.find((v) => v.memberId === member.id);
  const pct = (n) => (t.total ? (n / t.total) * 100 : 0);
  const rules = `Rules: more than ${t.thresholdPct}% yes of yes+no votes, with at least ${t.quorum} votes cast.`;
  const canClose = member && (member.isAdmin || member.canTrade);
  const form = p.status === "voting" ? (member ? `
        <form id="voteForm" class="vote-form">
          <fieldset><legend class="small">Your vote, ${esc(member.name)}${mine ? ` (currently <strong>${esc(mine.vote)}</strong>)` : ""}</legend>
            <div class="seg">
              ${["yes", "no", "abstain"].map((v) => `<label class="seg-opt"><input type="radio" name="vote" value="${v}" ${mine?.vote === v ? "checked" : ""} required /> <span>${v[0].toUpperCase() + v.slice(1)}</span></label>`).join("")}
            </div>
          </fieldset>
          <label class="field-block small">Comment <span class="muted">(required for a no)</span> <input name="comment" value="${esc(mine?.comment || "")}" maxlength="1000" placeholder="Why you voted this way" /></label>
          <button class="btn btn-primary btn-sm">${mine ? "Change vote" : "Cast vote"}</button>
        </form>` : `<p><button type="button" class="btn btn-primary btn-sm" data-signin>Sign in to vote</button></p>`) : "";
  const closeNote = p.status === "voting" && canClose ? `<label class="field-block small">Decision note when closing <span class="muted">(optional, saved with the result)</span><input id="decisionNote" maxlength="1000" placeholder="e.g. Approved at half size until the next earnings report" /></label>` : "";
  if (t.blind) return `
    <section class="panel vote-panel" aria-labelledby="vote-h">
      <h3 id="vote-h">Investment committee vote</h3>
      <p><strong>${t.total}</strong> of ${t.quorum} needed votes cast.</p>
      <p class="small muted">The split and everyone's comments stay hidden until you vote, so early votes don't sway later ones. ${rules}</p>
      ${form}${closeNote}
    </section>`;
  return `
    <section class="panel vote-panel" aria-labelledby="vote-h">
      <h3 id="vote-h">Investment committee vote</h3>
      <div class="tally-bar" aria-hidden="true"><span class="t-yes" style="width:${pct(t.counts.yes)}%"></span><span class="t-no" style="width:${pct(t.counts.no)}%"></span><span class="t-abs" style="width:${pct(t.counts.abstain)}%"></span></div>
      <p><strong>${t.counts.yes}</strong> yes · <strong>${t.counts.no}</strong> no · <strong>${t.counts.abstain}</strong> abstain
        <span class="muted small">(${t.yesPct.toFixed(0)}% of decisive votes)</span></p>
      <p class="small ${t.quorumMet ? "" : "tone-warn"}">${rules} ${t.quorumMet ? (t.passing ? `<span class="tone-good">Currently passing.</span>` : `<span class="tone-bad">Currently failing.</span>`) : `Quorum not yet met (${t.total}/${t.quorum}).`}</p>
      ${form}
      ${t.votes.length ? `<ul class="vote-list">${t.votes.map((v) => `<li><span class="vote-chip v-${esc(v.vote)}">${esc(v.vote)}</span> <strong>${esc(v.name)}</strong>${v.comment ? ` <span class="muted small">(${esc(v.comment)})</span>` : ""}</li>`).join("")}</ul>` : ""}
      ${closeNote}
      ${p.decisionNote ? `<p class="small"><strong>Decision note:</strong> ${esc(p.decisionNote)}</p>` : ""}
    </section>`;
}

// Buttons follow the server's rules: the author or an admin manages the pitch, a portfolio
// manager or admin closes the vote, a portfolio manager marks it executed.
function actionsFor(p) {
  const m = currentMember();
  const owner = m && (m.isAdmin || p.author === m.name);
  const allowed = (act) => (act === "close" ? m && (m.isAdmin || m.canTrade) : act === "executed" ? m?.canTrade : owner);
  return actionsList(p).filter(([act]) => allowed(act));
}
function actionsList(p) {
  const a = [];
  if (p.status === "draft") a.push(["open", "Open the vote", "btn-primary"], ["withdraw", "Withdraw", "btn-ghost"]);
  if (p.status === "voting") a.push(["close", "Close vote & record result", "btn-primary"], ["reopen", "Back to draft", "btn-ghost"], ["withdraw", "Withdraw", "btn-ghost"]);
  if (p.status === "approved") a.push(["executed", "Mark as executed", "btn-primary"]);
  if (p.status === "withdrawn") a.push(["reopen", "Reopen as draft", "btn-ghost"]);
  return a;
}

export async function mount(container, params) {
  const isNew = !params.id;
  let p;
  if (isNew) {
    p = { symbol: (params.symbol || "").toUpperCase(), direction: "buy" };
    // "Start a pitch from this": the server fills what it knows and says where each field came from
    // (?from=dcf|whycheap|desk|ask, ?ref=, DCF inputs). A form that still looks blank gets the same call without a source.
    if (p.symbol) {
      const qs = location.hash.split("?")[1] || "";
      const pre = await Promise.race([api(`/api/pitches/prefill/${encodeURIComponent(p.symbol)}${qs ? `?${qs}` : ""}`).catch(() => null), new Promise((r) => setTimeout(() => r(null), 4000))]);
      if (pre) {
        p = { ...p, ...pre.fields, priceNow: pre.price, prefillSources: pre.sources || {}, prefillLinks: pre.links || [], prefillNotes: pre.notes || [] };
        if (Object.keys(pre.fields || {}).length) p.prefillNote = "Prefilled below. Edit anything; nothing is saved until you press save.";
      }
    }
  } else {
    container.innerHTML = skeleton("text", { rows: 5, label: "Loading pitch" });
    try {
      p = await api(`/api/pitches/${encodeURIComponent(params.id)}`);
    } catch (err) {
      container.innerHTML = `<div class="page-head"><h2>Pitch not found</h2></div>${errorState({ title: "Couldn't load this pitch.", detail: err.message })}<p class="page-pad"><a href="#/pitches">← All pitches</a></p>`;
      return;
    }
  }
  const me = currentMember();
  const canEdit = !!me; // writing a new pitch
  const canManage = !!me && (isNew || me.isAdmin || p.author === me.name); // editing/deleting this one
  const editing = isNew || (container.dataset.editing === String(p.id) && ["draft", "voting"].includes(p.status));

  if (isNew && !canEdit) {
    const parts = [
      ["doc", "Thesis", "What the market misunderstands, and why now."],
      ["calendar", "Catalysts", "Events in the next 6 to 18 months that should close the gap."],
      ["alert", "Risks", "What would make the thesis wrong, and what would make us sell."],
      ["percent", "Valuation", "Multiples against peers and how the target was set."],
      ["target", "Bear, base and bull targets", "A price and a short story for each case."],
      ["briefcase", "Proposed size", "Buy, add, trim or sell, and what share of the fund."],
      ["vote", "Committee vote", "Members vote yes or no once the pitch is ready."],
    ];
    container.innerHTML = `
      <div class="page-head"><h2>New pitch${p.symbol ? ` <span class="company-name">${esc(p.symbol)}</span>` : ""}</h2></div>
      <section class="pitch-intro" aria-labelledby="pitchIntroH">
        <h3 id="pitchIntroH">${p.symbol ? `Pitch ${esc(p.symbol)} to the committee` : "Pitch an idea to the committee"}</h3>
        <p class="muted">Pitches are written under a member's name. Here is what one contains.</p>
        <ol class="pitch-parts">${parts.map(([ic, h, d]) => `<li><span class="pitch-part-icon">${icon(ic, { size: 18 })}</span><span><strong>${h}</strong><span class="muted small"> ${d}</span></span></li>`).join("")}</ol>
        <div class="pitch-intro-actions">
          <button type="button" class="btn btn-primary" data-signin>Sign in to write a pitch</button>
          <a href="#/pitches">See existing pitches</a>
        </div>
      </section>`;
    return;
  }

  let current = p.currentPrice;
  if (isNew && p.symbol && !current) {
    try { current = (await api(`/api/quotes?symbols=${encodeURIComponent(p.symbol)}`)).quotes?.[p.symbol]?.price ?? null; } catch { /* leave unknown */ }
  }
  const since = current && p.priceAtPitch ? current / p.priceAtPitch - 1 : null;
  const baseUpside = p.basePrice && (current || p.priceAtPitch) ? p.basePrice / (current || p.priceAtPitch) - 1 : null;

  container.innerHTML = `
    <div class="page-head">
      <div>
        <p class="crumb small"><a href="#/pitches">← All pitches</a></p>
        <h2>${isNew ? "New pitch" : `<span class="pitch-dir dir-${esc(p.direction)}">${esc(p.direction)}</span> ${esc(p.symbol)}`}${!isNew && p.title ? ` <span class="company-name">${esc(p.title)}</span>` : ""}</h2>
        ${!isNew ? `<p class="muted page-desc">${statusPill(p.status)} by ${p.authorId ? `<a href="#/members/${p.authorId}">${esc(p.author)}</a>` : esc(p.author)} · ${esc(p.createdAt.slice(0, 10))} · <a href="#/research/${encodeURIComponent(p.symbol)}">Research ${esc(p.symbol)}</a></p>` : `<p class="muted page-desc">Saved as a draft; open the vote when it's ready for the committee.${p.prefillNote ? ` <span id="prefillNote">${esc(p.prefillNote)}</span>` : ""}</p>${prefillPanel(p)}`}
      </div>
      ${!isNew && canEdit && !editing ? `<div class="page-actions">
        ${canManage && ["draft", "voting"].includes(p.status) ? `<button class="btn btn-ghost" id="editBtn">Edit</button>` : ""}
        ${actionsFor(p).map(([act, label, cls]) => `<button class="btn ${cls}" data-action="${act}">${label}</button>`).join("")}
        ${canManage && p.status === "draft" ? `<button class="btn btn-danger" id="deleteBtn">Delete</button>` : ""}
      </div>` : ""}
    </div>
    ${!isNew ? `
    <section class="summary" aria-label="Pitch numbers">
      <div class="stat"><div class="label">Price at pitch</div><div class="value">${p.priceAtPitch ? fmtUSD(p.priceAtPitch) : "—"}</div><div class="sub">${esc(p.createdAt.slice(0, 10))}</div></div>
      <div class="stat"><div class="label">Price now</div><div class="value">${current ? fmtUSD(current) : "—"}</div><div class="sub">${since !== null ? `${signed(since * 100, fmtPct(since * 100))} since pitch` : ""}</div></div>
      <div class="stat"><div class="label">Base-case target</div><div class="value">${p.basePrice ? fmtUSD(p.basePrice) : "—"}</div><div class="sub">${baseUpside !== null ? `${fmtPct(baseUpside * 100)} from here` : ""}</div></div>
      <div class="stat"><div class="label">Proposed size</div><div class="value">${p.sizePct ? `${p.sizePct}%` : "—"}</div><div class="sub">of the fund</div></div>
      <div class="stat"><div class="label">Confidence</div><div class="value">${p.confidencePct != null ? `${p.confidencePct}%` : "—"}</div><div class="sub">${p.horizonMonths ? `${p.horizonMonths}-month horizon` : ""}</div></div>
    </section>` : ""}
    <div class="research-layout">
      <div class="research-main">
        <section class="panel">${editing ? editor(p, isNew, current) : `${scenarioBar(p, current)}${readView(p)}`}</section>
      </div>
      ${!isNew ? `<aside class="research-side">${votePanel(p)}
        ${p.status !== "draft" ? `<section class="panel" id="rubricPanel" aria-labelledby="rub-h"></section>` : ""}
        ${["draft", "voting", "approved"].includes(p.status) ? `<section class="panel" aria-labelledby="fit-h"><div class="panel-head"><h3 id="fit-h">Fit with the fund</h3></div><div id="fitBody">${skeleton("text", { rows: 2, label: "Checking fit" })}</div></section>` : ""}
        ${can("ai") ? `<section class="panel" aria-labelledby="rt-h"><div class="panel-head"><h3 id="rt-h">Red team</h3></div><div id="redTeamBody">${skeleton("text", { rows: 3, label: "Loading the red team report" })}</div></section>` : ""}
        ${["approved", "executed"].includes(p.status) ? `<section class="panel" id="outcomePanel" aria-labelledby="outc-h"><h3 id="outc-h">Trades and outcome</h3>${skeleton("text", { rows: 2, label: "Loading trades" })}</section>` : ""}
        ${p.status === "approved" ? `<section class="panel"><h3>Next step</h3><p class="small">Place the trade, then record it under <a href="#/transactions?symbol=${encodeURIComponent(p.symbol)}">Transactions</a> and pick this pitch under "Linked pitch". Recording a linked buy marks the pitch executed and sets up its tripwires and review date.</p></section>` : ""}
      </aside>` : ""}
    </div>`;

  if (!isNew && el("fitBody")) loadFit(p);
  if (!isNew && el("rubricPanel")) import("./pitch/rubric.js").then((m) => m.mount(el("rubricPanel"), p.id)).catch((err) => console.warn("[pitch] rubric panel", err)); // E4
  if (!isNew && el("outcomePanel")) import("./pitch/outcome.js").then((m) => m.mount(el("outcomePanel"), p)).catch((err) => console.warn("[pitch] outcome panel", err));
  if (!isNew && can("ai")) loadRedTeam(p);
  if (!isNew && can("ai")) import("./pitch/committee.js").then((m) => m.mount(container, p)).catch((err) => console.warn("[pitch] committee panel", err)); // WS6
  el("primerBtn")?.addEventListener("click", () => draftWithAi(el("pitchForm")));
  el("editBtn")?.addEventListener("click", () => { container.dataset.editing = String(p.id); mount(container, params); });
  el("cancelEdit")?.addEventListener("click", () => { delete container.dataset.editing; mount(container, params); });

  if (editing) {
    const form = el("pitchForm");
    let liveCurrent = current;
    const refreshPriceInfo = () => {
      const info = el("pitchPriceInfo");
      if (info) info.innerHTML = priceInfoHtml(liveCurrent, Number(form.basePrice.value) || null);
      const label = el("horizonLabel");
      if (label) label.textContent = form.horizonMonths.value ? `(${form.horizonMonths.value}-month)` : "(set a time horizon above)";
    };
    if (el("sizingHelper")) import("./pitch/sizing.js").then((m) => m.mount(el("sizingHelper"), form)).catch((err) => console.warn("[pitch] sizing helper", err)); // E5
    form.basePrice.addEventListener("input", refreshPriceInfo);
    form.horizonMonths.addEventListener("input", refreshPriceInfo);
    let lastLookup = "";
    form.symbol.addEventListener("blur", async () => {
      const sym = form.symbol.value.trim().toUpperCase();
      if (!sym || sym === lastLookup) return;
      lastLookup = sym;
      try {
        liveCurrent = (await api(`/api/quotes?symbols=${encodeURIComponent(sym)}`)).quotes?.[sym]?.price ?? null;
      } catch { liveCurrent = null; }
      if (form.symbol.value.trim().toUpperCase() === sym) refreshPriceInfo();
    });
  }

  el("pitchForm")?.addEventListener("submit", guardSubmit(el("pitchForm"), async (key, e) => {
    const checked = [...e.target.querySelectorAll('[name="bearChecklistItem"]:checked')].map((x) => Number(x.value));
    const body = Object.fromEntries(new FormData(e.target).entries());
    delete body.bearChecklistItem;
    body.bearChecklist = JSON.stringify(checked);
    if (!body.symbol?.trim()) {
      e.target.symbol.setAttribute("aria-invalid", "true");
      e.target.symbol.focus();
      return;
    }
    try {
      const saved = isNew
        ? await api("/api/pitches", { method: "POST", body: JSON.stringify(body), idempotencyKey: key })
        : await api(`/api/pitches/${p.id}`, { method: "PUT", body: JSON.stringify(body) });
      try { sessionStorage.removeItem("pif_pitch_prefill"); } catch { /* ignore */ }
      delete container.dataset.editing;
      toast(isNew ? "Draft saved." : "Pitch updated.", { type: "success" });
      if (isNew) location.hash = `#/pitches/${saved.id}`;
      else mount(container, params);
    } catch (err) {
      toast(err.message, { type: "error" });
    }
  }));

  container.querySelectorAll("[data-action]").forEach((b) => b.addEventListener("click", async () => {
    const action = b.dataset.action;
    if (action === "withdraw" || action === "close") {
      const ok = await confirmAction({
        title: action === "close" ? "Close voting?" : "Withdraw this pitch?",
        body: action === "close" ? "The result is recorded as approved or rejected based on the current votes." : "It will be kept for the record but no longer voted on.",
        confirmLabel: action === "close" ? "Close vote" : "Withdraw",
      });
      if (!ok) return;
    }
    try {
      const r = await api(`/api/pitches/${p.id}/status`, { method: "POST", body: JSON.stringify({ action, note: action === "close" ? el("decisionNote")?.value || "" : undefined }) });
      toast(`Pitch is now ${r.status}.`, { type: "success" });
      mount(container, params);
    } catch (err) {
      toast(err.message, { type: "error" });
    }
  }));

  el("deleteBtn")?.addEventListener("click", async () => {
    if (!(await confirmAction({ title: "Delete this draft?", body: "This can't be undone.", confirmLabel: "Delete", danger: true }))) return;
    try {
      await api(`/api/pitches/${p.id}`, { method: "DELETE" });
      toast("Draft deleted.");
      location.hash = "#/pitches";
    } catch (err) { toast(err.message, { type: "error" }); }
  });

  // C2: y / n / a pick a vote (n then asks for the reason). Status line says what is selected.
  const vf = el("voteForm");
  if (vf) {
    const status = document.createElement("p");
    status.className = "small muted"; status.id = "voteStatus"; status.setAttribute("role", "status");
    status.textContent = "Keys: y = yes, n = no, a = abstain, then Enter to cast.";
    vf.append(status);
    const onKey = (e) => {
      if (!document.body.contains(vf)) { document.removeEventListener("keydown", onKey); return; }
      if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return;
      const v = { y: "yes", n: "no", a: "abstain" }[e.key.toLowerCase()];
      if (!v) return;
      const r = vf.querySelector(`input[name="vote"][value="${v}"]`);
      if (!r) return;
      r.checked = true;
      status.textContent = v === "no" ? "No selected. Say why in the comment, then press Enter to cast." : `${v === "yes" ? "Yes" : "Abstain"} selected. Press Enter to cast, or change with y / n / a.`;
      if (v === "no") vf.querySelector('[name="comment"]')?.focus(); else vf.querySelector("button")?.focus();
    };
    document.addEventListener("keydown", onKey);
    vf.addEventListener("change", (e) => { if (e.target.name === "vote") status.textContent = `${e.target.value} selected. Press Enter to cast.`; });
  }

  el("voteForm")?.addEventListener("submit", guardSubmit(el("voteForm"), async (key, e) => {
    const f = new FormData(e.target);
    if (!f.get("vote")) { toast("Choose yes, no or abstain.", { type: "error" }); return; }
    if (f.get("vote") === "no" && String(f.get("comment") || "").trim().length < 5) { toast("Say why you're voting no, in a few words.", { type: "error" }); return; }
    try {
      await api(`/api/pitches/${p.id}/vote`, { method: "POST", body: JSON.stringify({ vote: f.get("vote"), comment: f.get("comment") }), idempotencyKey: key });
      toast("Vote recorded.", { type: "success" });
      mount(container, params);
    } catch (err) {
      if (err.code === "signin_required") requestSignIn();
      toast(err.message, { type: "error" });
    }
  }));
}

function fitHtml(f) {
  if (!f.ok) return `<p class="muted small">${esc(f.reason)}</p>`;
  const row = (label, a, b, unit = "%") => `<tr><th scope="row">${label}</th><td>${a}${unit}</td><td>→ <strong>${b}${unit}</strong></td></tr>`;
  const issues = f.issues.map((i) => `<li class="${i.level === "breach" ? "fit-breach" : "muted"}"><strong>${esc(i.rule)}.</strong> ${esc(i.detail)}</li>`).join("");
  return `<table class="small fit-table"><tbody>
      ${row(`${esc(f.symbol)} weight`, f.before.position, f.after.position)}
      ${row(`${esc(f.sector)}`, f.before.sector, f.after.sector)}
      ${row("Cash", f.before.cash, f.after.cash)}
      ${row("Holdings", f.before.positions, f.after.positions, "")}
    </tbody></table>
    ${issues ? `<ul class="link-list small">${issues}</ul>` : `<p class="small">Within every policy limit.</p>`}`;
}

async function loadFit(p) {
  const box = el("fitBody");
  try { box.innerHTML = fitHtml(await api(`/api/pitches/${p.id}/fit`)); }
  catch (err) { box.innerHTML = `<p class="muted small">${esc(err.message)}</p>`; }
}

// ---- Research agents: red team and pitch primer (members with AI access) ----

const SEV = { high: "badge-danger", medium: "badge-warn", low: "" };

function redTeamHtml(r) {
  return `<p class="small">${esc(r.summary)}</p>
    <ol class="agent-objections">${r.objections.map((o) => `<li><p><span class="badge ${SEV[o.severity] || ""}">${esc(o.severity)}</span> <strong>${esc(o.title)}</strong></p>
      <p class="small">${esc(o.detail)}</p>
      <p class="muted small">Evidence: ${esc(o.evidence)} ${o.source_url ? `· ${sourceLink(o.source_url)}${o.sourced === false ? ` <span class="badge badge-warn">not read</span>` : ""}` : ""}</p></li>`).join("")}</ol>
    ${r.bearCase ? `<p class="pf-sub">Strongest bear case</p><p class="small">${esc(r.bearCase)}</p>` : ""}
    ${r.questions?.length ? `<p class="pf-sub">Answer before the vote</p><ul class="small">${r.questions.map((q) => `<li>${esc(q)}</li>`).join("")}</ul>` : ""}
    ${r.unbackedNumbers?.length ? `<p class="notice small">Check these numbers, no source backs them: ${r.unbackedNumbers.map(esc).join(", ")}</p>` : ""}
    <p class="muted small">AI-written, ${esc((r.createdAt || "").slice(0, 10))}. <a href="#/agents/runs/${r.runId}">How it was made</a></p>`;
}

async function loadRedTeam(p, { waited = 0 } = {}) {
  const box = el("redTeamBody");
  if (!box) return;
  let r;
  try { r = await api(`/api/pitches/${p.id}/red-team`); } catch (err) { box.innerHTML = `<p class="muted small">${esc(err.message)}</p>`; return; }
  const runBtn = (label) => `<button type="button" class="btn btn-ghost btn-sm" id="redTeamRun">${label}</button>`;
  box.innerHTML = r.report ? redTeamHtml(r.report) + runBtn("Run again")
    : r.running ? `<p class="agent-waiting small" role="status"><span class="agent-pulse" aria-hidden="true"></span> The red team is reading this pitch. Its objections will appear here, no need to refresh.</p>`
    : `<p class="muted small">A red team argues against the pitch using the app's data and lists the strongest objections, each with evidence. It runs on its own when the vote opens.</p>${runBtn("Run the red team now")}`;
  // A run started by the vote opening (or another member) shows up without a reload.
  if (!r.report && r.running && waited < 300) setTimeout(() => { if (box.isConnected) loadRedTeam(p, { waited: waited + 5 }); }, 5000);
  el("redTeamRun")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    try {
      const out = await withProgress(box, api(`/api/pitches/${p.id}/red-team`, { method: "POST" }), { workflow: "red_team", symbol: p.symbol, intro: "Reading the pitch", expect: "Up to two minutes" });
      box.innerHTML = redTeamHtml({ ...out.output, runId: out.runId, createdAt: new Date().toISOString() });
    } catch (err) { box.innerHTML = aiErrorHtml(err) + runBtn("Try again"); el("redTeamRun")?.addEventListener("click", () => loadRedTeam(p)); }
  });
}

async function draftWithAi(form) {
  const sym = form.symbol.value.trim().toUpperCase();
  const note = el("primerNote"), btn = el("primerBtn");
  if (!sym) { form.symbol.focus(); note.textContent = "Type a ticker first."; return; }
  btn.disabled = true;
  try {
    const { output: d, runId } = await withProgress(note, api("/api/agents/primer", { method: "POST", body: JSON.stringify({ symbol: sym }) }), { workflow: "pitch_primer", symbol: sym, intro: `Gathering ${sym}'s valuation, filings and ownership`, expect: "Up to a minute" });
    let filled = 0;
    for (const k of ["thesis", "catalysts", "risks", "valuation", "bullCase", "baseCase", "bearCase"]) {
      const f = form.elements[k];
      if (f && !f.value.trim() && d[k]) { f.value = `[AI draft: rewrite in your own words]\n${d[k]}`; f.classList.add("ai-drafted"); filled++; }
    }
    note.innerHTML = `${filled ? `${filled} section${filled === 1 ? "" : "s"} drafted (highlighted).` : "Every section already had text, so nothing was changed."} <a href="#/agents/runs/${runId}">See the data it used</a>${d.openQuestions?.length ? `<br>Still to find out: ${d.openQuestions.map(esc).join("; ")}` : ""}`;
    form.querySelector(".ai-drafted")?.scrollIntoView({ block: "center", behavior: "smooth" });
  } catch (err) { note.innerHTML = aiErrorHtml(err); }
  finally { btn.disabled = false; }
}
