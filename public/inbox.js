// Personal notifications: the bell for signed-in members opens this inbox (visitors keep the
// bell as a link to the fund's Alerts page). New ones arrive live over /api/events.
import { el, esc, api, toast, can, icon } from "./shared.js";
import { togglePopover } from "./ui/popover.js";

const state = { items: [], unread: 0, hasMore: false, loaded: false, fundAlerts: 0 };
const ICON = { mention: "at", pitchVoting: "vote", pitchResult: "check-circle", fundTrade: "briefcase", priceAlert: "trending-up", paperOrder: "flask", memberJoined: "user-plus" };
// Types that have no other live toast of their own (chat mentions and fund trades already do).
const TOAST = new Set(["pitchVoting", "pitchResult", "priceAlert", "paperOrder", "memberJoined"]);

const ago = (utc) => {
  const mins = Math.round((Date.now() - Date.parse(`${utc.replace(" ", "T")}Z`)) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  if (mins < 48 * 60) return `${Math.round(mins / 60)}h ago`;
  return new Date(`${utc.replace(" ", "T")}Z`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
};

export function itemHtml(n) {
  return `<li class="inbox-item ${n.readAt ? "" : "unread"}" data-note-id="${n.id}">
    <a href="${esc(n.link || "#/inbox")}" data-open="${n.id}">
      <span class="inbox-icon" aria-hidden="true">${icon(ICON[n.type] || "bell", { size: 16 })}</span>
      <span class="inbox-text"><strong>${esc(n.title)}</strong>${n.body ? `<span class="small muted">${esc(n.body)}</span>` : ""}<span class="small muted">${esc(ago(n.createdAt))}${n.readAt ? "" : '<span class="sr-only"> (unread)</span>'}</span></span>
    </a>
  </li>`;
}

// One bell: its badge counts alerts needing action plus unread notifications.
function updateBadge() {
  const b = el("inboxCount");
  const total = state.unread + state.fundAlerts;
  b.textContent = total > 9 ? "9+" : String(total);
  b.classList.toggle("hidden", !total);
  const parts = [state.fundAlerts ? `${state.fundAlerts} need attention` : "", state.unread ? `${state.unread} unread` : ""].filter(Boolean);
  el("inboxBtn").setAttribute("aria-label", parts.length ? `Alerts and notifications: ${parts.join(", ")}` : "Alerts and notifications");
}

let pop = null; // the open notifications popover, if any

function menuHtml() {
  return `
    <a class="inbox-fund" href="#/alerts" title="Fund alerts that need action: policy breaches, price moves, filings, earnings.">${icon("alert", { size: 14 })} <strong>Needs attention</strong>${state.fundAlerts ? `: ${state.fundAlerts} need action` : ": nothing right now"} →</a>
    <div class="inbox-head"><strong>Notifications</strong>
      ${state.unread ? `<button type="button" class="btn-link small" data-read-all>Mark all read</button>` : ""}</div>
    ${state.items.length ? `<ul class="inbox-list">${state.items.slice(0, 12).map(itemHtml).join("")}</ul>`
      : `<p class="muted small inbox-empty">${state.loaded ? "Nothing yet. You'll hear about votes, results of your pitches, fund trades, your price alerts and mentions here." : "Loading…"}</p>`}
    <div class="inbox-foot"><a href="#/inbox" class="small">See all notifications</a><a href="#/account/notify" class="small">Choose what you get</a></div>`;
}

// Redraw the list while the popover is open (new item arrived, load finished, marked read).
function renderMenu() {
  const body = pop?.el.querySelector(".ui-pop-body");
  if (body) body.innerHTML = menuHtml();
}

async function load() {
  try {
    const r = await api("/api/notifications?limit=30");
    state.items = r.items; state.unread = r.unread; state.hasMore = r.hasMore; state.loaded = true;
    updateBadge();
    renderMenu();
    window.dispatchEvent(new CustomEvent("pif:inbox-changed"));
  } catch { /* best effort */ }
}

export async function markRead(id) {
  const n = state.items.find((x) => x.id === id);
  if (n && !n.readAt) {
    n.readAt = new Date().toISOString();
    try { state.unread = (await api("/api/notifications/read", { method: "POST", body: JSON.stringify({ id }) })).unread; } catch { /* ignore */ }
    updateBadge();
  }
}

export async function markAllRead() {
  try { await api("/api/notifications/read", { method: "POST", body: JSON.stringify({ all: true }) }); } catch (err) { toast(err.message, { type: "error" }); return; }
  state.items.forEach((n) => { n.readAt ||= new Date().toISOString(); });
  state.unread = 0;
  updateBadge();
  window.dispatchEvent(new CustomEvent("pif:inbox-changed"));
}

export function inboxState() { return state; }

// The bell for members; the fund's action-needed count is passed in from app.js.
export function setFundAlertCount(n) { state.fundAlerts = n; updateBadge(); renderMenu(); }

export function initInbox() {
  const btn = el("inboxBtn");
  btn.addEventListener("click", () => {
    const handle = togglePopover({ anchor: btn, content: menuHtml(), label: "Alerts and notifications", placement: "bottom-end", width: 380, onClose: () => { pop = null; } });
    if (!handle) return;
    pop = handle;
    if (!state.loaded) load();
    handle.el.addEventListener("click", async (e) => {
      if (e.target.closest("[data-read-all]")) { await markAllRead(); renderMenu(); return; }
      const a = e.target.closest("a");
      if (!a) return;
      const id = Number(a.dataset.open);
      if (id) markRead(id);
      handle.close({ returnFocus: false });
    });
  });
  const sync = () => {
    const on = can("member");
    el("inboxBtn").classList.toggle("hidden", !on);
    if (!on) pop?.close({ returnFocus: false });
    if (on) load(); else { state.items = []; state.unread = 0; state.loaded = false; }
  };
  window.addEventListener("pif:session-changed", sync);
  sync();
  window.addEventListener("pif:live", (e) => {
    const { type, data } = e.detail;
    if (type === "hello" && can("member")) { load(); return; }
    if (type !== "notify") return;
    // A running summary (e.g. today's 13F filings) replaces its unread earlier version.
    if (data.replaces?.length) {
      const gone = new Set(data.replaces);
      state.unread = Math.max(0, state.unread - state.items.filter((n) => gone.has(n.id) && !n.readAt).length);
      state.items = state.items.filter((n) => !gone.has(n.id));
    }
    state.items.unshift(data);
    state.unread += 1;
    updateBadge();
    renderMenu();
    window.dispatchEvent(new CustomEvent("pif:inbox-changed"));
    if (TOAST.has(data.type)) toast(data.title, data.link ? { action: { label: "View", onClick: () => { markRead(data.id); location.hash = data.link; } } } : {});
  });
}
