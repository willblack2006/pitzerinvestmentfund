// Events tab (rebuild plan step 2.1): one timeline of dated public events for the company, newest
// first, grouped by month. Each row shows when it was filed (when the public could know) and, when
// different, when it happened. Server: routes/altEvents.js, lib/altEvents.
import { esc, api, safeUrl, skeleton, errorState, bindRetry, emptyState } from "../../shared.js";

const MONTH = (d) => new Date(`${d.slice(0, 7)}-15T00:00:00Z`).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const short = (d) => new Date(`${d}T00:00:00Z`).toLocaleString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400e3);

function row(e) {
  const lag = e.event_date && e.event_date !== e.filed_date ? daysBetween(e.event_date, e.filed_date) : 0;
  return `<li class="ev-row" data-kind="${esc(e.kind)}">
    <time class="ev-date small" datetime="${esc(e.filed_date)}">${esc(short(e.filed_date))}</time>
    <div class="ev-main">
      <p class="ev-title">${e.url ? `<a href="${safeUrl(e.url)}" target="_blank" rel="noopener">${esc(e.title)}<span class="sr-only"> (opens the source in a new tab)</span></a>` : esc(e.title)}</p>
      <p class="muted small">${esc(e.kindLabel)}${e.actor ? ` · ${esc(e.actor)}` : ""}${lag > 1 ? (e.kind === "report" ? ` · for the period ended ${esc(short(e.event_date))}` : ` · happened ${esc(short(e.event_date))}, public ${lag} days later`) : ""}</p>
    </div>
  </li>`;
}

export async function render(c, { symbol }) {
  const state = { kind: "", before: null, events: [], kinds: {}, counts: {}, done: false };
  c.innerHTML = `<section class="panel span-full" aria-label="Events timeline">
    <p class="muted small ev-note">From SEC filings (including insiders' open-market buys and sales), members of Congress' reported trades, and federal lobbying reports. Government contracts join this list next.</p>
    <div class="ev-body">${skeleton("rows", { rows: 6, label: "Loading events" })}</div></section>`;
  const body = c.querySelector(".ev-body");

  const draw = () => {
    const chips = Object.entries(state.counts).sort((a, b) => b[1].n - a[1].n);
    if (!state.events.length && !state.kind) {
      body.innerHTML = emptyState({ icon: "calendar", title: "No events yet", body: "The SEC filings collector runs every few hours for holdings and watchlist names. Other companies show up once they're on a watchlist." });
      return;
    }
    let month = "";
    const items = state.events.map((e) => {
      const m = e.filed_date.slice(0, 7);
      const head = m !== month ? `<li class="ev-month"><h4>${esc(MONTH(e.filed_date))}</h4></li>` : "";
      month = m;
      return head + row({ ...e, kindLabel: state.kinds[e.kind] || e.kind });
    }).join("");
    body.innerHTML = `<div class="chip-list ev-chips" role="group" aria-label="Show only">
        <button type="button" class="chip" data-kind="" aria-pressed="${!state.kind}">All</button>
        ${chips.map(([k, v]) => `<button type="button" class="chip" data-kind="${esc(k)}" aria-pressed="${state.kind === k}">${esc(state.kinds[k] || k)} <span class="muted">${v.n}</span></button>`).join("")}
      </div>
      <ol class="ev-list">${items}</ol>
      ${state.done ? "" : `<button type="button" class="btn btn-ghost btn-sm" data-more>Older events</button>`}`;
    body.querySelectorAll("[data-kind]").forEach((b) => b.addEventListener("click", () => { state.kind = b.dataset.kind; state.before = null; state.events = []; load(); }));
    body.querySelector("[data-more]")?.addEventListener("click", (e) => { e.currentTarget.disabled = true; load(true); });
  };

  const load = async (more = false) => {
    const qs = new URLSearchParams({ limit: "40" });
    if (state.kind) qs.set("kinds", state.kind);
    if (more && state.events.length) { qs.set("before", state.events.at(-1).filed_date); qs.set("beforeId", String(state.events.at(-1).id)); }
    let r;
    try { r = await api(`/api/alt-events/${encodeURIComponent(symbol)}?${qs}`); }
    catch (err) { body.innerHTML = errorState({ title: "Couldn't load events.", detail: err.message, retryId: "ev" }); bindRetry(body, "ev", () => load(more)); return; }
    if (!c.isConnected) return;
    state.kinds = r.kinds; state.counts = r.counts;
    const seen = new Set(state.events.map((e) => e.id));
    state.events.push(...r.events.filter((e) => !seen.has(e.id)));
    state.done = r.events.length < 40;
    draw();
  };
  await load();
}
