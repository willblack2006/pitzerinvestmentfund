import { el, esc, api, toast, icon, can, currentMember, sessionInfo, setSession, sessionReady, invalidateContext, promptAction } from "./shared.js";
import { initRouter } from "./router.js";
import { ROUTES } from "./routeMap.js";
import { initNotes } from "./notes.js";
import { initSelection } from "./selection.js";
import { initChat } from "./chat.js";
import { initAsk } from "./ai.js";
import { initInbox, setNeeds } from "./inbox.js";
import { loadNeeds } from "./needsYou.js";
import { initTickerPicker } from "./tickerPicker.js";
import { initCommandPalette, openPalette } from "./commandPalette.js";
import { initInteract } from "./interact.js";
import { togglePopover } from "./ui/popover.js";
import { setSideRunsMember } from "./sideRuns.js";
import { primaryNavHtml, moreSheetHtml, ACCOUNT_ITEMS, quickAddItems } from "./nav.js";

// The primary nav (and its phone "More" button) is generated from the nav manifest.
el("primaryNav").innerHTML = primaryNavHtml();

// Each page's code only downloads when the user actually navigates there, instead of every
// view in the app loading up front (the old eager imports were the biggest contributor to
// slow first loads, especially on phones).
const router = initRouter(ROUTES);

// Instant navigation: start downloading a page's code the moment a finger or pointer lands on its
// link (it takes ~100ms to finish a tap), and warm the main tabs once the first screen is idle.
const routeLoaders = Object.fromEntries(Object.entries({
  today: () => import("./views/today.js"), research: () => import("./views/researchHome.js"),
  screen: () => import("./views/screen.js"), macro: () => import("./views/macro.js"),
  performance: () => import("./views/performance.js"), agents: () => import("./views/agents.js"),
  watchlist: () => import("./views/watchlist.js"), pitches: () => import("./views/pitches.js"),
}));
const warmed = new Set();
function warm(name) {
  if (warmed.has(name) || !routeLoaders[name]) return;
  warmed.add(name);
  routeLoaders[name]().catch(() => warmed.delete(name));
}
const warmFromEvent = (e) => {
  const a = e.target.closest?.('a[href^="#/"]');
  if (a) warm(a.getAttribute("href").split("/")[1]);
};
document.addEventListener("pointerdown", warmFromEvent, { passive: true });
document.addEventListener("pointerover", (e) => { if (e.pointerType === "mouse") warmFromEvent(e); }, { passive: true });
document.addEventListener("focusin", warmFromEvent);
const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 1500));
idle(() => { if (!navigator.connection?.saveData) ["today", "research", "screen", "macro"].forEach(warm); }, { timeout: 4000 });

// Home-screen app / offline-first shell. A new deploy installs in the background; say so, so
// nobody runs half old, half new code for long.
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register("/sw.js").catch(() => { /* the app works without it */ });
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController) toast("PIF was updated.", { action: { label: "Refresh", onClick: () => location.reload() }, timeout: 15000 });
  });
}

// ---- Accounts: sign in, first-admin setup, account menu ----

const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

const GUEST_ICON = icon("user", { size: 20 });
let accountPop = null;

function updateAuthUI() {
  const m = currentMember();
  document.body.classList.toggle("signed-out", !m);
  // Signed in: a Sign in button on wide screens (the menu has one too). The menu button is always there.
  el("signInBtn").classList.toggle("hidden", !!m);
  const btn = el("accountBtn");
  btn.classList.toggle("is-guest", !m);
  el("accountInitials").innerHTML = m ? esc(initials(m.name)) : GUEST_ICON;
  el("accountLabel").textContent = m ? `Menu for ${m.name}` : "Menu";
  // Research agents are only for members an admin gave AI access.
  document.querySelectorAll("[data-requires=ai]").forEach((a) => a.classList.toggle("hidden", !(m && (m.canUseAi || m.isAdmin))));
  setSideRunsMember(m);
  accountPop?.close({ returnFocus: false });
}

// Account menu: opens through the shared popover (a bottom sheet on phones). Chat, glossary and
// settings live here so the phone header stays on one row.
function accountMenuHtml() {
  const m = currentMember();
  const link = (name, label, href) => `<a class="account-item" href="${href}">${icon(name)}<span>${label}</span></a>`;
  const act = (name, label, key) => `<button type="button" class="account-item" data-act="${key}">${icon(name)}<span>${label}</span></button>`;
  const who = m ? `<p class="account-who"><strong>${esc(m.name)}</strong><span class="muted small">${esc([m.title, m.isAdmin ? "Admin" : "", m.canTrade ? "Can trade" : ""].filter(Boolean).join(" · "))}</span></p>` : "";
  // Items come from the nav manifest; admin tools sit under their own subgroup.
  const items = ACCOUNT_ITEMS.filter((a) => a.group !== "admin" && (m || a.guest));
  const admin = m?.isAdmin ? ACCOUNT_ITEMS.filter((a) => a.group === "admin") : [];
  return `<div class="account-menu-body" data-account-menu>
    ${who}
    ${m ? act("message", "Club chat (members)", "chat") : ""}
    ${items.map((a) => link(a.icon, a.label, a.href)).join("")}
    ${admin.length ? `<p class="account-group" role="presentation">Admin</p>${admin.map((a) => link(a.icon, a.label, a.href)).join("")}` : ""}
    ${m ? `<hr class="account-sep" />` + act("x", "Sign out", "signout") : `<hr class="account-sep" />` + act("user", "Sign in", "signin")}
  </div>`;
}

// Phone: the bottom bar's last slot opens a sheet with everything that doesn't fit in the bar.
let morePop = null;
el("navMore").addEventListener("click", () => {
  morePop = togglePopover({ anchor: el("navMore"), content: moreSheetHtml({ ai: can("ai") }), label: "More", placement: "top-end", width: 260, onClose: () => { morePop = null; el("navMore").setAttribute("aria-expanded", "false"); } });
  el("navMore").setAttribute("aria-expanded", String(!!morePop));
  morePop?.el.addEventListener("click", (e) => { if (e.target.closest("a")) morePop.close({ returnFocus: false }); });
});

// M1: "+" opens quick-add: record a trade, add a ticker to a list, a note, or Ask PIF.
let quickPop = null;
el("navQuick")?.addEventListener("click", () => {
  const items = quickAddItems({ member: can("member"), trader: can("trade"), ai: can("ai") });
  if (!items.length) { openSignIn(); return; }
  const html = `<div class="account-menu-body quick-add" data-quick-add>${items.map((i) => i.href ? `<a class="account-item" href="${i.href}"><span>${esc(i.label)}</span></a>` : `<button type="button" class="account-item" data-quick="${i.key}"><span>${esc(i.label)}</span></button>`).join("")}</div>`;
  quickPop = togglePopover({ anchor: el("navQuick"), content: html, label: "Quick add", placement: "top", width: 260, onClose: () => { quickPop = null; el("navQuick").setAttribute("aria-expanded", "false"); } });
  el("navQuick").setAttribute("aria-expanded", String(!!quickPop));
  quickPop?.el.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-quick]");
    if (e.target.closest("a")) { quickPop.close({ returnFocus: false }); return; }
    if (!b) return;
    quickPop.close({ returnFocus: false });
    if (b.dataset.quick === "note") (await import("./notes.js")).openNoteDrawer({});
    else if (b.dataset.quick === "list") {
      const sym = ((await promptAction({ title: "Add a ticker to a list", label: "Which ticker?", placeholder: "e.g. AAPL", confirmLabel: "Continue", maxLength: 10 })) || "").toUpperCase();
      if (/^[A-Z0-9.\-]{1,10}$/.test(sym)) (await import("./listMenu.js")).openListMenu(el("navQuick"), sym);
      else if (sym) toast("Enter a ticker like AAPL or BRK-B.", { type: "error" });
    }
  });
});

el("accountBtn").addEventListener("click", () => {
  accountPop = togglePopover({ anchor: el("accountBtn"), content: accountMenuHtml(), label: "Menu", placement: "bottom-end", width: 260, onClose: () => { accountPop = null; } });
  accountPop?.el.addEventListener("click", async (e) => {
    const target = e.target.closest("a, [data-act]");
    if (!target) return;
    const act = target.dataset.act;
    accountPop.close({ returnFocus: !!act });
    if (act === "chat") el("chatBtn").click();
    else if (act === "signin") openSignIn();
    else if (act === "signout") {
      try { await api("/api/auth/logout", { method: "POST" }); } catch { /* signed out anyway */ }
      setSession({ member: null });
      el("accountBtn").focus();
      toast("Signed out.");
    }
  });
});

let signInReturnFocus = null;
function openDialog(id) {
  signInReturnFocus = document.activeElement;
  const d = el(id);
  d.querySelector("form")?.reset();
  d.querySelector(".error")?.classList.add("hidden");
  d.showModal();
}
// A fresh install has no accounts: the first sign-in creates the admin instead.
function openSignIn() {
  openDialog(sessionInfo().setupNeeded ? "setupDialog" : "signInDialog");
}

async function afterSignIn(member, message) {
  setSession({ member, setupNeeded: false });
  document.querySelectorAll("dialog[open]").forEach((d) => d.close());
  toast(message, { type: "success" });
  (signInReturnFocus?.isConnected && !signInReturnFocus.closest(".hidden") ? signInReturnFocus : el("accountBtn")).focus();
}

function showFormError(id, err) {
  el(id).textContent = err.message;
  el(id).classList.remove("hidden");
}

el("signInBtn").addEventListener("click", openSignIn);
document.querySelectorAll("[data-close-dialog]").forEach((b) => b.addEventListener("click", () => b.closest("dialog").close()));
el("confirmCancel").addEventListener("click", () => el("confirmDialog").close());

el("signInForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    const r = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ email: f.get("email"), password: f.get("password") }) });
    await afterSignIn(r.member, `Welcome back, ${r.member.name.split(" ")[0]}.`);
  } catch (err) {
    showFormError("signInError", err);
    e.target.password.select();
  }
});

el("setupForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target).entries());
  try {
    const r = await api("/api/auth/setup", { method: "POST", body: JSON.stringify(f) });
    await afterSignIn(r.member, "Admin account created. Invite members from Settings.");
  } catch (err) {
    showFormError("setupError", err);
  }
});

window.addEventListener("pif:request-signin", openSignIn);
window.addEventListener("pif:session-changed", () => { updateAuthUI(); connectLive(); router.rerender(); refreshAlertBadge(); });
window.addEventListener("pif:auth-expired", () => {
  toast("You've been signed out. Sign in again to continue.", { type: "error", action: { label: "Sign in", onClick: openSignIn } });
});
document.body.addEventListener("click", (e) => {
  if (e.target.closest("[data-signin]")) openSignIn();
});

// ---- Live updates: fund changes reach every open page (and, later, chat) ----

// Pages whose data comes from the real fund; they re-render when a portfolio manager changes it.
const FUND_PAGES = new Set(["", "today", "performance", "risk", "allocation", "transactions", "dividends", "alerts", "factors"]);
let live = null;
function connectLive() {
  live?.close();
  live = null;
  if (!currentMember()) return; // visitors get no stream (the server would answer 401 and EventSource would retry forever)
  live = new EventSource("/api/events");
  // This tab's stream id: presence (livePresence.js) ties "who's viewing" to it. Registered
  // before the generic forwarder below so listeners see the new id.
  live.addEventListener("hello", (e) => { try { window.__pifLiveClientId = JSON.parse(e.data).clientId || null; } catch { /* keep old */ } });
  live.addEventListener("fund.changed", (e) => {
    const d = JSON.parse(e.data);
    invalidateContext();
    window.dispatchEvent(new CustomEvent("pif:fund-changed", { detail: d }));
    if (d.by && d.by !== currentMember()?.name) toast(describeChange(d));
    const section = location.hash.replace(/^#\/?/, "").split("/")[0];
    // Don't yank a page out from under someone mid-edit.
    const busy = document.querySelector("dialog[open]") || document.activeElement?.closest("#view input, #view textarea, #view select");
    if (FUND_PAGES.has(section) && !busy) router.rerender();
    badgeSoon();
  });
  // The scheduler announces new action items (e.g. a tripwire), so the badge needn't poll.
  live.addEventListener("alerts.changed", () => badgeSoon());
  // Chat and presence (members only) are handled in chat.js.
  for (const type of ["hello", "notify", "presence", "chat.message", "chat.edited", "chat.deleted", "chat.reaction", "chat.mention",
    // Team feed (WS7): new items, comments, reactions, agents answering, presence, runs ending.
    "feed", "feed.comment", "feed.comment_deleted", "feed.reaction", "feed.agent_working", "feed.presence", "feed.removed", "run_started", "run_finished"]) {
    live.addEventListener(type, (e) => window.dispatchEvent(new CustomEvent("pif:live", { detail: { type, data: JSON.parse(e.data) } })));
  }
}
function describeChange({ action, detail = {}, by }) {
  const who = by || "Someone";
  const n = (v) => Number(v).toLocaleString("en-US", { maximumFractionDigits: 4 });
  switch (action) {
    case "transaction.buy": return `${who} bought ${n(detail.shares)} ${detail.symbol}.`;
    case "transaction.sell": return `${who} sold ${n(detail.shares)} ${detail.symbol}.`;
    case "transaction.dividend": case "dividend.received": return `${who} recorded a ${detail.symbol} dividend.`;
    case "position.add": return `${who} added ${detail.symbol} to the holdings.`;
    case "position.edit": return `${who} updated ${detail.symbol}.`;
    case "position.delete": return `${who} removed ${detail.symbol} from the holdings.`;
    case "settings.update": return `${who} updated the fund's cash or settings.`;
    default: return `${who} updated the fund.`;
  }
}

// ---- Alerts badge (count of items needing action) ----

// Several changes in a row refresh the badge once.
let badgeTimer = null;
function badgeSoon() { clearTimeout(badgeTimer); badgeTimer = setTimeout(refreshAlertBadge, 1500); }

async function refreshAlertBadge() {
  if (!currentMember()) return;
  try {
    // One count for the bell: fund alerts needing action + approvals + votes + mentions (see needsYou.js).
    setNeeds(await loadNeeds({ force: true }));
  } catch { /* badge is best-effort */ }
}

// ---- Global ticker search ----
// Wide screens show the box in the header. At 900px and under it is an icon that opens the box
// over the whole header row (back button, Esc or a pick closes it).

const topbar = document.querySelector(".topbar");
const compactHeader = window.matchMedia("(max-width: 900px)");
function setSearchOpen(open) {
  topbar.classList.toggle("searching", open);
  el("searchToggle").setAttribute("aria-expanded", String(open));
}
function openSearch() {
  if (compactHeader.matches) { openPalette(); return; } // phone: the full-screen palette, with recents
  if (compactHeader.matches) setSearchOpen(true);
  el("jumpInput").focus();
}
function closeSearch({ restoreFocus = false } = {}) {
  if (!topbar.classList.contains("searching")) return;
  setSearchOpen(false);
  if (restoreFocus) el("searchToggle").focus();
}
el("searchToggle").addEventListener("click", openSearch);
el("searchBack").addEventListener("click", () => closeSearch({ restoreFocus: true }));
el("jumpInput").addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return; // the picker handles the first Esc when its list is open
  if (compactHeader.matches) closeSearch({ restoreFocus: true });
  else el("jumpInput").blur();
});
el("jumpForm").addEventListener("focusout", () => {
  setTimeout(() => { if (!el("jumpForm").contains(document.activeElement)) closeSearch(); }, 150);
});
compactHeader.addEventListener("change", () => setSearchOpen(false));
window.addEventListener("hashchange", () => closeSearch());

el("jumpForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const symbol = el("jumpInput").value.trim().toUpperCase().replace(/[^A-Z0-9.\-^=]/g, "");
  if (!symbol) {
    el("jumpInput").focus();
    return;
  }
  location.hash = `#/research/${encodeURIComponent(symbol)}/overview`; // a search opens Overview, not the last tab you used
  document.querySelectorAll("#jumpForm .tp-list").forEach((l) => l.classList.add("hidden"));
  el("jumpInput").setAttribute("aria-expanded", "false");
  el("jumpInput").value = "";
  el("jumpInput").blur();
  closeSearch();
});

initCommandPalette(); // Cmd/Ctrl+K
initInteract(); // ticker hover card, row menus, ? cheat sheet

// "/" focuses search from anywhere (unless already typing in a field).
document.addEventListener("keydown", (e) => {
  if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  if (t.closest("input, textarea, select, [contenteditable]") || document.querySelector("dialog[open]")) return;
  e.preventDefault();
  openSearch();
});

// ---- Header height and scrolling tab bars ----

// Sticky bars under the header (.tabnav, .jump-nav) read --topbar-h so they stick right below it.
// On wide screens the header is a fixed sidebar, so nothing sits under it.
const sidebarMode = window.matchMedia("(min-width: 1024px)");
const setTopbarHeight = () => document.documentElement.style.setProperty("--topbar-h", sidebarMode.matches ? "0px" : `${topbar.offsetHeight}px`);
sidebarMode.addEventListener?.("change", setTopbarHeight);
setTopbarHeight();
if (window.ResizeObserver) new ResizeObserver(setTopbarHeight).observe(topbar);
else window.addEventListener("resize", setTopbarHeight);

// Horizontal tab bars (.nav, .subtabs, .tabnav) fade at an edge when more is hidden past it, and
// the current tab is scrolled into view the first time a bar appears.
const TAB_BARS = ".nav, .subtabs, .tabnav";
const seenBars = new WeakSet();
function updateFades(bar) {
  const max = bar.scrollWidth - bar.clientWidth;
  bar.classList.toggle("fade-start", max > 1 && bar.scrollLeft > 1);
  bar.classList.toggle("fade-end", max > 1 && bar.scrollLeft < max - 1);
}
function syncTabBars() {
  for (const bar of document.querySelectorAll(TAB_BARS)) {
    bar.classList.add("scroll-fade");
    if (!seenBars.has(bar) && bar.clientWidth) {
      seenBars.add(bar);
      const active = bar.querySelector('[aria-current="page"], .active');
      if (active && bar.scrollWidth > bar.clientWidth) {
        bar.scrollLeft += active.getBoundingClientRect().left - bar.getBoundingClientRect().left - (bar.clientWidth - active.offsetWidth) / 2;
      }
    }
    updateFades(bar);
  }
}
let tabBarFrame = 0;
const scheduleTabBars = () => { cancelAnimationFrame(tabBarFrame); tabBarFrame = requestAnimationFrame(syncTabBars); };
document.addEventListener("scroll", (e) => { if (e.target.matches?.(TAB_BARS)) updateFades(e.target); }, true);
new MutationObserver(scheduleTabBars).observe(el("view"), { childList: true, subtree: true });
window.addEventListener("hashchange", () => {
  // A bar that is reused for the next page (the header nav) should re-center on its new current item.
  document.querySelectorAll(".nav").forEach((b) => seenBars.delete(b));
  scheduleTabBars();
});
window.addEventListener("resize", scheduleTabBars);
window.addEventListener("pif:route-rendered", scheduleTabBars);
scheduleTabBars();

sessionReady().then(() => { updateAuthUI(); connectLive(); });
initNotes();
initSelection();
initChat();
initAsk();
initInbox();
initTickerPicker();
refreshAlertBadge();
// Live events cover fund changes and tripwires. Alerts that come from prices moving aren't
// announced, so a background refresh stays, but only while the tab is visible; coming back to
// the tab refreshes right away.
setInterval(() => { if (!document.hidden) refreshAlertBadge(); }, 10 * 60 * 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) badgeSoon(); });
