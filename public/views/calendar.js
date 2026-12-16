import { ptDay } from "../ui/dates.js";
import { esc, api, pageHead, subTabs, skeleton, errorState, bindRetry, confirmAction } from "../shared.js";
import { mySectors, sectorChip, loadSectorMap } from "../ui/sectorLens.js";
import { MARKET_TABS } from "./insiders.js";
import { getView, setView } from "../ui/table.js";
import { toast, fmtUSD } from "../shared.js";

const TYPE_LABEL = { earnings: "Earnings", "ex-dividend": "Ex-dividend", macro: "Macro", fomc: "FOMC", opex: "Options expiration", "month-end": "Month end" };
const TYPE_CLASS = { earnings: "badge-watch", "ex-dividend": "", macro: "badge-warn", fomc: "badge-warn", opex: "", "month-end": "" };

const state = { sector: false, view: "list", months: 3, scope: "all", symbol: "", week: "" };
const DEFAULTS = { view: "list", months: "3", scope: "all", symbol: "", week: "" };
const SCOPES = [["all", "All"], ["holdings", "Holdings"], ["watchlist", "Watchlist"], ["macro", "Macro"], ["mine", "My lists"]];
let last = null; // { events, owned, watched, mine } from the latest load
let keyHandler = null;

const eventSymbol = (e) => (e.type === "earnings" || e.type === "ex-dividend" ? e.title.split(" ")[0] : null);
export function filterEvents(events, { scope, symbol, week, owned = [], watched = [], mine = [], inSector = null }, today = ptDay()) {
  const end = new Date(Date.parse(`${today}T00:00:00Z`) + 7 * 864e5).toISOString().slice(0, 10);
  return events.filter((e) => {
    const sym = eventSymbol(e);
    if (symbol && sym !== symbol) return false;
    if (inSector && !(sym && inSector.includes(sym))) return false; // "My sector": company events only
    if (week && !(e.date >= today && e.date < end)) return false;
    if (scope === "holdings") return sym && owned.includes(sym);
    if (scope === "watchlist") return sym && watched.includes(sym);
    if (scope === "mine") return sym && mine.includes(sym);
    if (scope === "macro") return !sym;
    return true;
  });
}

function groupByMonth(events) {
  const groups = new Map();
  for (const e of events) {
    const key = e.date.slice(0, 7);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  return groups;
}

function listView(events) {
  const groups = groupByMonth(events);
  return [...groups.entries()].map(([month, rows]) => `
    <section class="panel" aria-label="${esc(month)}">
      <h3>${esc(new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }))}</h3>
      <ul class="link-list small">${rows.map((e) => `
        <li><button type="button" class="btn-link cal-open" data-ev="${esc(e.date)}|${esc(e.title)}"><strong>${esc(e.date)}</strong></button>: <span class="badge ${TYPE_CLASS[e.type] || ""}">${esc(TYPE_LABEL[e.type] || e.type)}</span> ${esc(e.title)}${e.detail ? ` <span class="muted">(${esc(e.detail)})</span>` : ""}</li>`).join("")}</ul>
    </section>`).join("");
}

// A short label that still fits a phone-width day cell: the ticker for company events.
function shortLabel(e) {
  if (e.type === "earnings") return e.title.replace(/ earnings$/, "");
  if (e.type === "ex-dividend") return `${e.title.replace(/ ex-dividend$/, "")} ex-div`;
  if (e.type === "macro") return /CPI/.test(e.title) ? "CPI" : /Jobs/.test(e.title) ? "Jobs" : e.title;
  if (e.type === "opex") return /Quarterly/.test(e.title) ? "OpEx+rebal" : "OpEx";
  if (e.type === "month-end") return "Month end";
  return e.title;
}

const LEGEND = `<p class="cal-legend small">${Object.entries(TYPE_LABEL).map(([t, l]) => `<span class="cal-event cal-${t}">${esc(l)}</span>`).join("")}</p>`;

function monthGrid(events, monthKey) {
  const [y, m] = monthKey.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const startDow = first.getUTCDay();
  const byDay = new Map();
  for (const e of events) if (e.date.slice(0, 7) === monthKey) {
    const d = Number(e.date.slice(8, 10));
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(e);
  }
  const cells = [];
  for (let i = 0; i < startDow; i++) cells.push(`<div class="cal-cell cal-empty" aria-hidden="true"></div>`);
  for (let d = 1; d <= daysInMonth; d++) {
    const dayEvents = byDay.get(d) || [];
    cells.push(`<div class="cal-cell"><div class="cal-daynum">${d}</div>${dayEvents.map((e) => `<div class="cal-event cal-${e.type}" role="button" tabindex="0" data-ev="${esc(e.date)}|${esc(e.title)}" title="${esc(e.title)}${e.detail ? `: ${esc(e.detail)}` : ""}"><span class="sr-only">${esc(TYPE_LABEL[e.type] || e.type)}: </span>${esc(shortLabel(e))}</div>`).join("")}</div>`);
  }
  const monthName = first.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  return `
    <h3 class="cal-month">${esc(monthName)}</h3>
    <div class="cal-grid-head" aria-hidden="true">${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => `<div>${d}</div>`).join("")}</div>
    <div class="cal-grid">${cells.join("")}</div>`;
}

async function load(container) {
  const box = document.getElementById("calBody");
  if (!box) return;
  box.innerHTML = skeleton("rows", { rows: 6, label: "Gathering earnings, ex-dividend dates, CPI/jobs releases and options-expiration dates" });
  let r;
  try {
    r = await api(`/api/calendar?months=${state.months}`);
  } catch (err) {
    box.innerHTML = errorState({ title: "Couldn't load the calendar.", detail: err.message, retryId: "load" });
    bindRetry(box, "load", () => load(container));
    return;
  }
  if (!document.getElementById("calBody")) return;
  const mine = (await api("/api/prefs").catch(() => ({}))).myTickers || [];
  last = { ...r, mine };
  paint(box, r);
}

function paint(box, r) {
  const mineSectors = mySectors();
  const inSector = state.sector && mineSectors.length ? Object.keys(last.sectorMap || {}).filter((k) => mineSectors.includes(last.sectorMap[k])) : null;
  const events = filterEvents(r.events, { ...state, owned: r.owned, watched: r.watched, mine: last.mine, inSector });
  const months = [...new Set(events.map((e) => e.date.slice(0, 7)))];
  box.innerHTML = `
    <div class="filter-chips" role="group" aria-label="Filter events">
      ${SCOPES.map(([k, l]) => `<button type="button" class="filter-chip" aria-pressed="${state.scope === k}" data-scope="${k}">${l}</button>`).join("")}
      <span class="filter-sep" aria-hidden="true"></span>
      <button type="button" class="filter-chip" aria-pressed="${!!state.week}" data-week="1">This week</button>
      ${sectorChip(!!state.sector, { id: "calSector" })}
      <label class="field-inline small">Ticker <input id="calSym" size="7" value="${esc(state.symbol)}" placeholder="AAPL" aria-label="Filter to one ticker" /></label>
      <button type="button" class="btn btn-ghost btn-sm" id="calToday" title="Jump to today (t)">Today</button>
      <span class="muted small">${events.length} event${events.length === 1 ? "" : "s"}</span>
    </div>
    ${events.length ? "" : `<p class="muted small page-pad">No events match these filters.</p>`}
    ${!r.finnhubConfigured || !r.fredConfigured ? `<p class="notice small">${!r.finnhubConfigured ? "Earnings dates need a Finnhub API key. " : ""}${!r.fredConfigured ? "CPI/jobs release dates need a FRED API key." : ""}</p>` : ""}
    ${state.view === "list" ? listView(events) : LEGEND + months.map((m) => monthGrid(events, m)).join("")}
    <p class="muted small page-pad">FOMC dates come from the Federal Reserve's own calendar and show the decision day of each two-day meeting; confirm on <a href="https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm" target="_blank" rel="noopener">federalreserve.gov<span class="sr-only"> (opens in new tab)</span></a>.</p>`;
}

const persist = () => setView({ view: state.view, months: String(state.months), scope: state.scope, symbol: state.symbol, week: state.week }, DEFAULTS, "calendar");

function jumpToday() {
  const today = ptDay();
  const el = [...document.querySelectorAll("#calBody [data-ev]")].find((x) => x.dataset.ev.split("|")[0] >= today);
  if (el) { el.scrollIntoView({ block: "center", behavior: "smooth" }); el.focus?.({ preventScroll: true }); } else toast("No upcoming events in this view.", { type: "info" });
}

async function openCard(key) {
  const [date, ...t] = key.split("|");
  const e = last?.events.find((x) => x.date === date && x.title === t.join("|"));
  if (!e) return;
  const sym = eventSymbol(e);
  let host = document.getElementById("calCard");
  if (!host) { host = document.createElement("aside"); host.id = "calCard"; host.className = "panel cal-card"; host.setAttribute("aria-label", "Event details"); host.tabIndex = -1; document.getElementById("calBody").before(host); }
  host.innerHTML = `<div class="panel-head"><h3>${esc(e.title)}</h3><button type="button" class="btn btn-ghost btn-sm" data-close aria-label="Close event details">Close</button></div>
    <p class="small"><strong>${esc(e.date)}</strong> <span class="badge ${TYPE_CLASS[e.type] || ""}">${esc(TYPE_LABEL[e.type] || e.type)}</span> ${e.detail ? esc(e.detail) : ""}</p>
    <div id="calCardBody" class="small muted">${sym ? "Loading…" : ""}</div>
    <p class="small">${sym ? `<a class="btn btn-ghost btn-sm" href="#/research/${encodeURIComponent(sym)}">Open ${esc(sym)}</a> <a class="btn btn-ghost btn-sm" href="#/research/${encodeURIComponent(sym)}/thesis?alert=1">Add alert</a> <button type="button" class="btn btn-ghost btn-sm" data-only="${esc(sym)}">Only ${esc(sym)}</button>` : ""}</p>`;
  host.querySelector("[data-close]").addEventListener("click", () => host.remove());
  host.querySelector("[data-only]")?.addEventListener("click", (ev) => { state.symbol = ev.target.dataset.only; persist(); host.remove(); paint(document.getElementById("calBody"), last); });
  host.focus();
  if (sym) {
    const c = await api(`/api/ticker-card/${encodeURIComponent(sym)}`).catch(() => null);
    const body = host.querySelector("#calCardBody");
    if (body) body.textContent = c ? [c.price != null ? `Last ${fmtUSD(c.price)}` : null, c.position?.weight != null ? `Fund weight ${(c.position.weight * (c.position.weight < 1 ? 100 : 1)).toFixed(1)}%` : "Not held by the fund", c.watchlists?.length ? `On: ${c.watchlists.map((w) => w.name || w).join(", ")}` : null].filter(Boolean).join(" · ") : "No quote data right now.";
  }
}

export const title = "Market calendar";

export async function mount(container) {
  const v = getView(DEFAULTS, "calendar");
  Object.assign(state, { view: v.view === "month" ? "month" : "list", months: [1, 3, 6, 12].includes(Number(v.months)) ? Number(v.months) : 3, scope: SCOPES.some(([k]) => k === v.scope) ? v.scope : "all", symbol: String(v.symbol || "").toUpperCase(), week: v.week ? "1" : "" });
  container.innerHTML = subTabs(MARKET_TABS, "#/calendar") +
    pageHead("Market &amp; event calendar", "Earnings, ex-dividend dates, CPI/jobs releases, options expiration and S&P-style quarterly rebalance dates for the fund's holdings and watchlist.");
  container.innerHTML += `
    <section class="panel page-pad-panel" aria-labelledby="cal-h">
      <div class="panel-head">
        <h3 id="cal-h">Upcoming events</h3>
        <div class="toolbar">
          <div class="seg seg-sm" role="group" aria-label="View">
            ${[["list", "List"], ["month", "Month"]].map(([v, l]) => `<button type="button" class="seg-btn" data-view="${v}" aria-pressed="${state.view === v}">${l}</button>`).join("")}
          </div>
          <label class="field-inline">Months ahead
            <select id="calMonths">${[1, 3, 6, 12].map((n) => `<option value="${n}" ${n === state.months ? "selected" : ""}>${n}</option>`).join("")}</select>
          </label>
          <a class="btn btn-ghost btn-sm" href="/api/calendar.ics?months=${state.months}" id="icsLink">Export .ics</a>
          <button type="button" class="btn btn-ghost btn-sm" id="icsSub">Subscribe link</button>
        </div>
      </div>
      <div id="calBody"></div>
    </section>`;
  load(container);
  container.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => {
    state.view = b.dataset.view; persist();
    container.querySelectorAll("[data-view]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    load(container);
  }));
  document.getElementById("calMonths").addEventListener("change", (e) => {
    state.months = Number(e.target.value); persist();
    document.getElementById("icsLink").href = `/api/calendar.ics?months=${state.months}`;
    load(container);
  });
  const body = document.getElementById("calBody");
  body.addEventListener("click", async (e) => {
    const sc = e.target.closest("[data-scope]"), wk = e.target.closest("[data-week]"), ev = e.target.closest("[data-ev]");
    if (e.target.closest("#calSector")) {
      if (!state.sector && !last.sectorMap) last.sectorMap = await loadSectorMap();
      state.sector = !state.sector; paint(body, last);
    } else if (sc) { state.scope = sc.dataset.scope; persist(); paint(body, last); }
    else if (wk) { state.week = state.week ? "" : "1"; persist(); paint(body, last); }
    else if (e.target.closest("#calToday")) jumpToday();
    else if (ev) openCard(ev.dataset.ev);
  });
  body.addEventListener("change", (e) => { if (e.target.id === "calSym") { state.symbol = e.target.value.trim().toUpperCase(); persist(); paint(body, last); } });
  body.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.matches?.("[data-ev]") && e.target.tagName !== "BUTTON") { e.preventDefault(); openCard(e.target.dataset.ev); } });
  if (keyHandler) document.removeEventListener("keydown", keyHandler);
  keyHandler = (e) => {
    if (!document.getElementById("calBody")) { document.removeEventListener("keydown", keyHandler); return; }
    if (e.key !== "t" || e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return;
    jumpToday();
  };
  document.addEventListener("keydown", keyHandler);
  document.getElementById("icsSub").addEventListener("click", async () => {
    if (!(await confirmAction({ title: "Create a private subscribe link?", body: "Anyone with the link can read this calendar. Making a new one turns the old link off.", confirmLabel: "Create link" }))) return;
    try {
      const r = await api("/api/calendar/ics-token", { method: "POST" });
      const url = location.origin + r.path;
      try { await navigator.clipboard.writeText(url); toast("Subscribe link copied. Paste it into your calendar app (Add by URL).", { type: "success", timeout: 12000 }); } catch { toast(url, { type: "info", timeout: 20000 }); }
    } catch (err) { toast(err.message, { type: "error" }); }
  });
}