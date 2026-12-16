// Personal notifications: the bell for signed-in members opens this inbox (visitors keep the
// bell as a link to the fund's Alerts page). New ones arrive live over /api/events.
import { ago } from "./ui/dates.js";
import { el, esc, api, toast, can, icon } from "./shared.js";
import { togglePopover } from "./ui/popover.js";
import { staleLabel, loadNeeds } from "./needsYou.js";

const state = { items: [], unread: 0, hasMore: false, loaded: false, needs: null };
const ICON = { mention: "at", pitchVoting: "vote", pitchResult: "check-circle", fundTrade: "briefcase", priceAlert: "trending-up", paperOrder: "flask", memberJoined: "user-plus" };
// Types that have no other live toast of their own (chat mentions and fund trades already do).
const TOAST = new Set(["pitchVoting", "pitchResult", "priceAlert", "paperOrder", "memberJoined"]);

export function itemHtml(n) {
  return `<li class="inbox-item ${n.readAt ? "" : "unread"}" data-note-id="${n.id}">
    <a href="${esc(n.link || "#/inbox")}" data-open="${n.id}">
      <span class="inbox-icon" aria-hidden="true">${icon(ICON[n.type] || "bell", { size: 16 })}</span>
      <span class="inbox-text"><strong>${esc(n.title)}</strong>${n.body ? `<span class="small muted">${esc(n.body)}</span>` : ""}<span class="small muted">${esc(ago(n.createdAt))}${n.readAt ? "" : '<span class="sr-only"> (unread)</span>'}</span></span>
    </a>
  </li>`;
}

// One bell, one list: the badge is the number of things that need you (fund alerts needing action, approvals,
// votes, mentions, personal notifications). It is not the count of every unread notification: agent digests and
// roundups used to push it past 190.
function needsCount() { return state.needs?.count || 0; }
function updateBadge() {
  const b = el("inboxBtn") && el("inboxCount");
  if (!b) return;
  const total = needsCount();
  b.textContent = total > 9 ? "9+" : String(total);
  b.classList.toggle("hidden", !total);
  el("inboxBtn").setAttribute("aria-label", total ? `Needs you: ${total} item${total === 1 ? "" : "s"}` : "Needs you: nothing right now");
}

let pop = null; // the open notifications popover, if any

const KIND_LABEL = { vote: "Vote", approval: "Approval", alert: "Alert", mention: "Mention" };
function needItem(i) {
  const href = i.kind === "alert" ? alertHrefFor(i.alert) : i.href;
  const age = staleLabel(i);
  return `<li class="inbox-item need-item need-${i.kind}"><${href ? `a href="${esc(href)}" data-need` : "span"}>
      <span class="inbox-text"><strong>${esc(i.title)}</strong><span class="small muted">${esc(KIND_LABEL[i.kind])}${i.detail ? ` · ${esc(String(i.detail).slice(0, 90))}` : ""}${age ? ` · <span class="need-stale">${esc(age)}</span>` : ""}</span></span>
    </${href ? "a" : "span"}></li>`;
}
function alertHrefFor(a) {
  if (!a) return "#/alerts";
  return a.pitchId ? `#/pitches/${a.pitchId}` : a.type === "policy" ? "#/allocation" : a.symbol ? `#/research/${encodeURIComponent(a.symbol)}` : "#/alerts";
}

function menuHtml() {
  const n = state.needs;
  const items = n?.items || [];
  const recent = state.items.filter((x) => !x.readAt).slice(0, 4);
  return `
    <div class="inbox-head"><strong>Needs you</strong><a href="#/alerts" class="small" data-need>${items.length > 8 ? `See all ${items.length}` : "Open full list"} →</a></div>
    ${items.length ? `<ul class="inbox-list">${items.slice(0, 8).map(needItem).join("")}</ul>`
      : `<p class="muted small inbox-empty">${n ? "Nothing needs you right now." : "Loading…"}</p>`}
    ${n?.unreadPersonal ? `<p class="small muted need-note"><a href="#/inbox" data-need>${n.unreadPersonal} unread notification${n.unreadPersonal === 1 ? "" : "s"} about you</a></p>` : ""}
    ${recent.length ? `<div class="inbox-head"><strong>New notifications</strong>${state.unread ? `<button type="button" class="btn-link small" data-read-all>Mark all read</button>` : ""}</div>
      <ul class="inbox-list">${recent.map(itemHtml).join("")}</ul>` : ""}
    <div class="inbox-foot"><a href="#/inbox" class="small">All notifications</a><a href="#/account/notify" class="small">Choose what you get</a></div>`;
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
  refreshNeeds();
  window.dispatchEvent(new CustomEvent("pif:inbox-changed"));
}

export function inboxState() { return state; }
const refreshNeeds = () => loadNeeds({ force: true }).then((n) => setNeeds(n)).catch(() => {});

// The bell for members; app.js hands in the combined needs-you list (public/needsYou.js).
export function setNeeds(needs) { state.needs = needs; updateBadge(); renderMenu(); }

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
    if (on) load(); else { state.items = []; state.unread = 0; state.loaded = false; state.needs = null; updateBadge(); }
  };
  window.addEventListener("pif:session-changed", sync);
  // An approval decided on Today (or anywhere that fires this) refreshes the bell's count.
  window.addEventListener("pif:needs-changed", () => loadNeeds().then(setNeeds).catch(() => {}));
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
    refreshNeeds();
    window.dispatchEvent(new CustomEvent("pif:inbox-changed"));
    if (TOAST.has(data.type)) toast(data.title, data.link ? { action: { label: "View", onClick: () => { markRead(data.id); location.hash = data.link; } } } : {});
  });
}
