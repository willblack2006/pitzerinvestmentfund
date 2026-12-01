// Name matches (rebuild plan step 1.3): company names from outside sources (congress reports,
// contract awards, lobbying filings) that the app couldn't match to a ticker on its own. A member
// picks the right company or marks it "not a listed company"; the answer is reused from then on.
// Route #/name-matches. Server: routes/securities.js, lib/securityMaster.js.
import { esc, api, can, pageHead, lockedHint, skeleton, errorState, emptyState, toast, subTabs } from "../shared.js";

export const title = "Name matches";

const TABS = [["pending", "To review"], ["confirmed", "Confirmed"], ["rejected", "Not listed"], ["auto", "Matched automatically"]];
const pct = (s) => `${Math.round((s || 0) * 100)}%`;

function card(a, status) {
  const cands = a.candidates || [];
  if (status !== "pending") {
    return `<li class="nm-item">
      <div class="nm-name"><strong>${esc(a.alias_raw)}</strong><span class="muted small">${esc(a.source || "")}${a.seen > 1 ? ` · seen ${a.seen} times` : ""}</span></div>
      <div class="nm-result">${a.ticker ? `<a href="#/research/${encodeURIComponent(a.ticker)}">${esc(a.ticker)}</a>` : `<span class="muted">Not a listed company</span>`}
        <span class="muted small">${status === "auto" ? `${esc(a.method)}${a.method === "fuzzy" ? `, ${pct(a.confidence)} alike` : ""}` : a.reviewer ? `by ${esc(a.reviewer)}` : ""}</span>
        <button type="button" class="btn btn-ghost btn-sm" data-reopen="${a.id}">${status === "auto" ? "Wrong? Review" : "Undo"}</button></div>
    </li>`;
  }
  return `<li class="nm-item" data-id="${a.id}">
    <div class="nm-name"><strong>${esc(a.alias_raw)}</strong><span class="muted small">${esc(a.source || "")}${a.seen > 1 ? ` · seen ${a.seen} times` : ""}</span></div>
    <div class="nm-choices" role="group" aria-label="Pick the company for ${esc(a.alias_raw)}">
      ${cands.map((c) => `<button type="button" class="nm-choice" data-confirm="${esc(c.ticker)}"><strong>${esc(c.ticker)}</strong> <span>${esc(c.name)}</span> <span class="muted small">${pct(c.score)} alike</span></button>`).join("")}
      ${cands.length ? "" : `<p class="muted small">No close names in the security list.</p>`}
      <form class="nm-other" data-other><label class="sr-only" for="nmo${a.id}">Another ticker</label>
        <input id="nmo${a.id}" placeholder="Ticker" autocomplete="off" maxlength="12" />
        <button type="submit" class="btn btn-ghost btn-sm">Use</button></form>
      <button type="button" class="btn btn-ghost btn-sm" data-reject>Not a listed company</button>
    </div>
  </li>`;
}

async function load(container, status) {
  const body = container.querySelector(".page-pad");
  let r;
  try { r = await api(`/api/securities/aliases?status=${status}`); }
  catch (err) { body.innerHTML = errorState({ title: "Couldn't load name matches.", detail: err.message }); return; }
  const c = r.counts;
  const note = !c.securities
    ? `<p class="spend-banner is-warn">The security list is empty, so nothing can be matched yet. It loads from SEC and Nasdaq Trader on the next collector run (see <a href="#/data-health">Data health</a>).</p>` : "";
  const list = r.aliases.length
    ? `<ol class="nm-list">${r.aliases.map((a) => card(a, status)).join("")}</ol>`
    : emptyState({ icon: "check-circle", title: status === "pending" ? "Nothing to review" : "Nothing here yet", body: status === "pending" ? "New names show up here when a data source mentions a company the app can't place on its own." : "" });
  body.innerHTML = `${note}<p class="muted small nm-counts">${c.securities.toLocaleString()} securities in the list · ${c.auto} matched automatically · ${c.confirmed} confirmed · ${c.rejected} not listed</p>${list}`;
  bind(container, status);
}

function bind(container, status) {
  const act = async (url, body, msg) => {
    try { await api(url, { method: "POST", body }); toast(msg, { type: "success" }); load(container, status); }
    catch (err) { toast(err.message, { type: "error" }); }
  };
  container.querySelectorAll(".nm-item[data-id]").forEach((li) => {
    const id = li.dataset.id;
    li.querySelectorAll("[data-confirm]").forEach((b) => b.addEventListener("click", () => act(`/api/securities/aliases/${id}/confirm`, { ticker: b.dataset.confirm }, `Matched to ${b.dataset.confirm}.`)));
    li.querySelector("[data-reject]")?.addEventListener("click", () => act(`/api/securities/aliases/${id}/reject`, {}, "Marked as not a listed company."));
    li.querySelector("[data-other]")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const t = e.target.querySelector("input").value.trim().toUpperCase();
      if (t) act(`/api/securities/aliases/${id}/confirm`, { ticker: t }, `Matched to ${t}.`);
    });
  });
  container.querySelectorAll("[data-reopen]").forEach((b) => b.addEventListener("click", () => act(`/api/securities/aliases/${b.dataset.reopen}/reopen`, {}, "Back in the review queue.")));
}

export async function mount(container, params = {}) {
  if (!can("member")) {
    container.innerHTML = pageHead("Name matches") + `<div class="toolbar">${lockedHint("Sign in to review name matches.", "member")}</div>`;
    return;
  }
  const status = TABS.some(([k]) => k === params.tab) ? params.tab : "pending";
  container.innerHTML = pageHead("Name matches", "Company names from congress reports, contracts and other filings that need a person to say which ticker they mean. Each answer is reused from then on.")
    + subTabs(TABS.map(([k, label]) => [`#/name-matches${k === "pending" ? "" : `/${k}`}`, label]), `#/name-matches${status === "pending" ? "" : `/${status}`}`)
    + `<div class="page-pad">${skeleton("rows", { rows: 5 })}</div>`;
  await load(container, status);
}
