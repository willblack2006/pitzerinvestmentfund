// PR-14 interaction kit: ticker hover/long-press card (X1), row menu (X2), "?" cheat sheet (X4).
// Everything is delegated from document, so any `a[href^="#/research/"]` or `[data-ticker]` element
// gets it without edits in the views. Nothing touches the DOM until initInteract() runs.
import { api, esc, can, icon, signed, fmtUSD, fmtPct, fmtNum } from "./shared.js";
import { openPopover } from "./ui/popover.js";

const LINK = 'a[href^="#/research/"]';
const HOVER_MS = 300, LONG_PRESS_MS = 450, CARD_TTL = 3 * 60 * 1000;
const typing = (t) => !!t?.closest?.("input, textarea, select, [contenteditable]");

// The ticker an element stands for: a research link, or a data-ticker attribute on anything but a form field.
export function symbolOf(node) {
  const el = node?.closest?.(`${LINK}, [data-ticker]:not(input):not(textarea):not(select)`);
  if (!el) return null;
  let raw = el.dataset?.ticker;
  if (!raw) { const m = (el.getAttribute("href") || "").match(/^#\/research\/([^/?]+)/); raw = m ? decodeURIComponent(m[1]) : ""; }
  raw = raw.trim().toUpperCase();
  return /^[A-Z0-9.\-^=]{1,12}$/.test(raw) ? { el, symbol: raw } : null;
}

// ---- Ticker card (X1) ----
const cardCache = new Map();
function loadCard(symbol) {
  const hit = cardCache.get(symbol);
  if (hit && Date.now() - hit.at < CARD_TTL) return hit.p;
  const p = api(`/api/ticker-card/${encodeURIComponent(symbol)}`).catch((err) => { cardCache.delete(symbol); throw err; });
  cardCache.set(symbol, { at: Date.now(), p });
  return p;
}
const enc = encodeURIComponent;
function cardHtml(symbol, d) {
  const pos = d.position;
  return `<div class="tcard">
    <div class="tcard-head"><strong>${esc(symbol)}</strong> <span class="muted small">${esc(d.name || "")}</span></div>
    <div class="tcard-price"><span class="tcard-px">${d.price != null ? fmtUSD(d.price) : "—"}</span> ${d.changePct != null ? `<span class="small">${signed(d.changePct, fmtPct(d.changePct))} <span class="muted">day</span></span>` : ""}</div>
    <p class="small tcard-row">${pos ? `Fund holds <strong>${fmtNum(pos.shares)}</strong> shares${pos.weight != null ? ` · ${fmtPct(pos.weight * 100)} of NAV` : ""}` : `<span class="muted">Not held by the fund</span>`}</p>
    <p class="small tcard-row">${d.watchlists?.length ? `On: ${d.watchlists.map(esc).join(", ")}` : `<span class="muted">On no list</span>`}</p>
    <div class="tcard-links small"><a href="#/research/${enc(symbol)}">Research</a><a href="#/pitches/new/${enc(symbol)}">Pitch</a><a href="#/compare/${enc(symbol)}">Compare</a><button type="button" class="btn-link small" data-rowmenu>More…</button></div>
  </div>`;
}

let card = null; // { pop, anchor }
function closeCard() { card?.pop.close({ returnFocus: false }); card = null; }

async function showCard(anchor, symbol, { takeFocus = false } = {}) {
  if (!can("member")) return;
  if (card?.anchor === anchor) return;
  closeCard();
  const prev = document.activeElement;
  const pop = openPopover({ anchor, content: `<p class="muted small tcard-pad">Loading ${esc(symbol)}…</p>`, label: `${symbol} summary`, width: 280, placement: "top-start", onClose: () => { if (card?.pop === pop) card = null; } });
  card = { pop, anchor };
  if (!takeFocus && prev && prev !== document.body) prev.focus({ preventScroll: true }); // hover must not steal focus
  pop.el.addEventListener("mouseleave", () => scheduleHide());
  pop.el.addEventListener("mouseenter", () => clearTimeout(hideTimer));
  try {
    const d = await loadCard(symbol);
    if (card?.pop !== pop) return;
    pop.el.querySelector(".ui-pop-body").innerHTML = cardHtml(symbol, d);
    pop.reposition();
    pop.el.querySelector("[data-rowmenu]")?.addEventListener("click", () => { closeCard(); openRowMenu(anchor, symbol); });
    pop.el.querySelectorAll("a").forEach((a) => a.addEventListener("click", closeCard));
  } catch {
    if (card?.pop === pop) pop.el.querySelector(".ui-pop-body").innerHTML = `<p class="small tcard-pad">Couldn't load ${esc(symbol)} just now.</p>`;
  }
}
let hoverTimer = 0, hideTimer = 0;
function scheduleHide() { clearTimeout(hideTimer); hideTimer = setTimeout(closeCard, 250); }

// ---- Row menu (X2): one registry of ticker actions ----
export function rowMenuItems(symbol, { trader = false } = {}) {
  const e = enc(symbol);
  return [
    { id: "open", label: "Open research", icon: "external-link", href: `#/research/${e}` },
    { id: "list", label: "Add to list…", icon: "briefcase" },
    { id: "pitch", label: "Start a pitch", icon: "megaphone", href: `#/pitches/new/${e}` },
    { id: "alert", label: "Set price alert", icon: "bell", href: `#/research/${e}/thesis?alert=1` },
    { id: "compare", label: "Compare with…", icon: "eye", href: `#/compare/${e}` },
    ...(trader ? [{ id: "trade", label: "Record trade", icon: "plus", href: `#/transactions?symbol=${e}` }] : []),
  ];
}

export function openRowMenu(anchor, symbol) {
  if (!can("member")) return null;
  closeCard();
  const items = rowMenuItems(symbol, { trader: can("trade") });
  const html = `<div class="menu-list" role="menu" aria-label="Actions for ${esc(symbol)}">${items.map((i) => `<button type="button" role="menuitem" class="menu-item" data-act="${i.id}">${icon(i.icon, { size: 16 })}<span>${esc(i.label)}</span></button>`).join("")}</div>`;
  const pop = openPopover({ anchor, content: html, label: `Actions for ${symbol}`, placement: "bottom-start", width: 220 });
  const btns = [...pop.el.querySelectorAll(".menu-item")];
  pop.el.addEventListener("keydown", (e) => {
    const i = btns.indexOf(document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); btns[(i + 1) % btns.length].focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length].focus(); }
  });
  btns.forEach((b) => b.addEventListener("click", async () => {
    const it = items.find((x) => x.id === b.dataset.act);
    if (it.id === "list") { pop.close({ returnFocus: false }); const { openListMenu } = await import("./listMenu.js"); openListMenu(anchor, symbol); return; }
    pop.close({ returnFocus: false });
    location.hash = it.href;
  }));
  return pop;
}

// A visible "⋯" after the first ticker link in each table row, so the menu is reachable without a mouse.
function decorateRows(root = document) {
  for (const tr of root.querySelectorAll("table tr")) {
    if (tr.querySelector(".row-menu-btn")) continue;
    const link = tr.querySelector(`td ${LINK}, th[scope="row"] ${LINK}`);
    if (!link || link.closest(".ui-pop")) continue;
    const s = symbolOf(link);
    if (!s) continue;
    const b = document.createElement("button");
    b.type = "button"; b.className = "row-menu-btn"; b.dataset.rowmenuFor = s.symbol;
    b.setAttribute("aria-haspopup", "menu"); b.setAttribute("aria-label", `Actions for ${s.symbol}`); b.textContent = "⋯";
    link.after(b);
  }
}

// ---- "?" cheat sheet (X4) ----
export const SHORTCUTS = [
  ["/", "Search for a ticker"], ["Cmd/Ctrl + K", "Command palette: pages, tickers, actions (try “pitch NVDA”)"],
  ["N", "New note (members)"], ["A", "Ask PIF (AI members)"], ["?", "This list"],
  ["G then H", "Go to Holdings"], ["G then P", "Go to Performance"], ["G then R", "Go to Research"], ["G then I", "Go to Ideas (Screener)"],
  ["G then M", "Go to Market"], ["G then T", "Go to Transactions"],
  ["Hover or long-press a ticker", "Peek card; Shift + Enter on a focused ticker opens it for the keyboard"],
  ["Right-click, long-press, or M on a ticker; or the ⋯ button", "Row menu: research, lists, pitch, alert, compare, trade"],
  ["Esc", "Close a card, menu or dialog"],
];
const GO = { h: "#/", p: "#/performance", r: "#/research", i: "#/screen", m: "#/market", t: "#/transactions" };
let sheet = null;
export function openCheatSheet() {
  if (sheet) return;
  const opener = document.activeElement;
  const root = document.createElement("div");
  root.className = "palette-backdrop";
  root.innerHTML = `<div class="palette cheat" role="dialog" aria-modal="true" aria-labelledby="cheatH" tabindex="-1">
    <h3 id="cheatH" class="cheat-h">Keyboard shortcuts</h3>
    <dl class="cheat-list">${SHORTCUTS.map(([k, d]) => `<dt><kbd>${esc(k)}</kbd></dt><dd>${esc(d)}</dd>`).join("")}</dl>
    <div class="palette-foot"><button type="button" class="btn btn-ghost btn-sm" data-close>Close</button></div></div>`;
  document.body.append(root);
  const box = root.firstElementChild;
  const close = () => { root.remove(); document.removeEventListener("keydown", onKey, true); sheet = null; if (opener?.isConnected) opener.focus(); };
  const onKey = (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === "Tab") { e.preventDefault(); box.querySelector("[data-close]").focus(); }
  };
  document.addEventListener("keydown", onKey, true);
  root.addEventListener("mousedown", (e) => { if (e.target === root) close(); });
  root.querySelector("[data-close]").addEventListener("click", close);
  sheet = { close };
  box.focus();
}

export function initInteract() {
  // Hover (desktop mouse only).
  document.addEventListener("pointerover", (e) => {
    if (e.pointerType !== "mouse") return;
    const s = symbolOf(e.target);
    if (!s || s.el.closest(".ui-pop")) return;
    clearTimeout(hoverTimer); clearTimeout(hideTimer);
    hoverTimer = setTimeout(() => showCard(s.el, s.symbol), HOVER_MS);
  });
  document.addEventListener("pointerout", (e) => {
    if (e.pointerType !== "mouse") return;
    if (!symbolOf(e.target)) return;
    clearTimeout(hoverTimer);
    scheduleHide();
  });
  // Long-press (touch): card, or the row menu when the press is inside a table row.
  let press = null;
  document.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse") return;
    const s = symbolOf(e.target) || symbolOf(e.target.closest?.("tr")?.querySelector(LINK));
    if (!s || s.el.closest(".ui-pop")) return;
    const x = e.clientX, y = e.clientY;
    press = { x, y, fired: false, t: setTimeout(() => { press.fired = true; (e.target.closest("tr") ? openRowMenu : (a, sym) => showCard(a, sym, { takeFocus: true }))(s.el, s.symbol); }, LONG_PRESS_MS) };
  });
  const cancel = () => { if (press) clearTimeout(press.t); };
  document.addEventListener("pointermove", (e) => { if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) cancel(); });
  document.addEventListener("pointerup", cancel);
  document.addEventListener("pointercancel", cancel);
  document.addEventListener("click", (e) => { if (press?.fired) { e.preventDefault(); e.stopPropagation(); } press = null; }, true);
  document.addEventListener("contextmenu", (e) => {
    const inRow = e.target.closest?.("tr");
    const s = symbolOf(e.target) || (inRow && symbolOf(inRow.querySelector(LINK)));
    if (!s || !(inRow || s.el.matches("[data-ticker]")) || !can("member")) return;
    e.preventDefault();
    openRowMenu(s.el, s.symbol);
  });
  document.addEventListener("click", (e) => {
    const b = e.target.closest?.(".row-menu-btn");
    if (b) openRowMenu(b, b.dataset.rowmenuFor);
  });
  // Keyboard: Shift+Enter opens the card, M or the menu key opens the row menu, on a focused ticker.
  document.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
    const s = symbolOf(document.activeElement);
    if (s && e.key === "Enter" && e.shiftKey) { e.preventDefault(); showCard(s.el, s.symbol, { takeFocus: true }); return; }
    if (s && (e.key === "m" || e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) { e.preventDefault(); openRowMenu(s.el, s.symbol); return; }
    if (document.querySelector("dialog[open], .palette-backdrop")) return;
    if (e.key === "?") { e.preventDefault(); openCheatSheet(); return; }
    // g then a letter
    if (e.key === "g" && !e.shiftKey) { goPending = Date.now(); return; }
    if (goPending && Date.now() - goPending < 1500 && GO[e.key]) { goPending = 0; e.preventDefault(); location.hash = GO[e.key]; return; }
    goPending = 0;
  });
  window.addEventListener("hashchange", () => { closeCard(); clearTimeout(hoverTimer); });
  let frame = 0;
  const view = document.getElementById("view");
  if (view) new MutationObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => decorateRows(view)); }).observe(view, { childList: true, subtree: true });
}
let goPending = 0;
