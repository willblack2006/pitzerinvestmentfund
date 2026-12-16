export const el = (id) => document.getElementById(id);
// Canonical formatters. Every helper returns "—" for null/undefined/NaN/±Infinity and writes
// negatives with the true minus sign (U+2212), never "-" from toFixed.
// Units: fmtUSD = dollars; fmtRatio/fmtSignedRatio take FRACTIONS (0.123 -> "12.3%");
// fmtPct/fmtPctPts take PERCENT POINTS (12.3 -> "12.3%"). Do not mix the two.
const DASH = "—";
const MINUS = "−";
const ok = (n) => typeof n === "number" && Number.isFinite(n);
const sgn = (n) => (n < 0 ? MINUS : "");
export const fmtUSD = (n, digits = 2) => (ok(n) ? `${sgn(n)}${Math.abs(n).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits })}` : DASH);
// Signed percent points: 1.234 -> "+1.23%", -1.234 -> "−1.23%".
export const fmtPct = (n, digits = 2) => (ok(n) ? `${n < 0 ? MINUS : n > 0 ? "+" : ""}${Math.abs(n).toFixed(digits)}%` : DASH);
// Unsigned percent points (negatives keep the minus): 12.34 -> "12.3%".
// A value that rounds to zero shows no sign ("-0.0%" reads as a bug).
const zeroAt = (n, digits) => Number(Math.abs(n).toFixed(digits)) === 0;
export const fmtPctPts = (n, digits = 1) => (ok(n) ? `${n < 0 && !zeroAt(n, digits) ? MINUS : ""}${Math.abs(n).toFixed(digits)}%` : DASH);
export const fmtNum = (n) => (ok(n) ? n.toLocaleString("en-US").replace(/^-/, MINUS) : DASH);
// Ratios stored as fractions (0.123 -> "12.3%").
export const fmtRatio = (n, digits = 1) => (ok(n) ? `${n < 0 && !zeroAt(n * 100, digits) ? MINUS : ""}${(Math.abs(n) * 100).toFixed(digits)}%` : DASH);
export const fmtSignedRatio = (n, digits = 1) => (ok(n) ? `${n < 0 ? MINUS : n > 0 ? "+" : ""}${(Math.abs(n) * 100).toFixed(digits)}%` : DASH);
export const fmtX = (n, digits = 1) => (ok(n) ? `${sgn(n)}${Math.abs(n).toFixed(digits)}×` : DASH);
// Compact money: 1.5e9 -> "$1.5B", -2e9 -> "−$2.0B" (never "$-2000M").
export const fmtMoneyCompact = (n) => {
  if (!ok(n)) return DASH;
  const a = Math.abs(n);
  const [div, suf, d] = a >= 1e12 ? [1e12, "T", 2] : a >= 1e9 ? [1e9, "B", 1] : a >= 1e6 ? [1e6, "M", 1] : a >= 1e3 ? [1e3, "K", 1] : [1, "", 0];
  return `${sgn(n)}$${(a / div).toFixed(d)}${suf}`;
};
// Gain since purchase above 500%: the Schwab cost basis is far below today's price (old or pre-split lot).
// `gainPts` is in percent points; returns "" when not applicable.
export const lowBasisBadge = (gainPts) =>
  ok(gainPts) && gainPts > 500
    ? ` <span class="muted small" title="Cost basis from Schwab is far below today's price (e.g. an old or pre-split purchase)">Low-basis lot</span>`
    : "";
export const fmtCompact = (n) =>
  ok(n) ? `${sgn(n)}${new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(Math.abs(n))}` : DASH;

// Every value that comes from the database or a third-party API goes through esc() before
// being interpolated into innerHTML: theses, news headlines and insider names are untrusted.
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

// Only allow http(s) links from external data (blocks javascript: URLs in news feeds).
export const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? esc(u) : "#");

// Gain/loss with a sign (+/−) so it never relies on red/green alone. Missing values
// stay neutral instead of defaulting to "positive".
// `invert`: for numbers where up is the bad direction (e.g. rising short interest), so the
// color matches the meaning while the arrow still shows the direction.
// `neutral`: arrow only, no green/red, for gaps to a model value or a price target (a target
// above the price is not a gain, and showing it green reads like a buy signal).
export function signed(value, formatted, { invert = false, neutral = false } = {}) {
  if (value === null || value === undefined || Number.isNaN(value)) return `<span class="muted">—</span>`;
  const good = !neutral && (invert ? value < 0 : value > 0), bad = !neutral && (invert ? value > 0 : value < 0);
  const cls = good ? "gain-pos" : bad ? "gain-neg" : "";
  // Direction is shown by the sign and the colour, not by triangles: "+" when the formatted text
  // has no sign of its own, and a true minus for negatives.
  let text = String(formatted ?? value);
  if (value > 0 && !/^[+]/.test(text)) text = `+${text}`;
  if (value < 0) text = text.replace(/^-/, "−");
  const word = value > 0 ? "up" : value < 0 ? "down" : "";
  return `<span class="${cls}">${word ? `<span class="sr-only">${word} </span>` : ""}${text}</span>`;
}

// ---- Signed-in member (cookie session; loaded once by app.js from /api/auth/session) ----
// can("member")  → signed in (notes, chat, pitches, theses, watchlist, votes, paper trading)
// can("trade")   → portfolio manager: holdings, trades, cash, dividends
// can("admin")   → members and fund settings
// can("ai")      → AI access AND the server has a provider (session.aiConfigured); false hides every AI button
let session = { member: null, setupNeeded: false, loaded: false };

export function currentMember() { return session.member; }
export function sessionInfo() { return session; }
export function can(cap = "member") {
  const m = session.member;
  if (!m) return false;
  return cap === "member" || (cap === "trade" && m.canTrade) || (cap === "ai" && (m.canUseAi || m.isAdmin) && session.aiConfigured !== false) || (cap === "admin" && m.isAdmin);
}
export function setSession(next) {
  const before = session.member?.id ?? null;
  session = { ...session, ...next, loaded: true };
  prefs = session.member ? { ...(next.prefs || (session.member?.id === before ? prefs : {})) } : readLocalPrefs();
  applyTheme();
  applyDensity();
  if ((session.member?.id ?? null) !== before) window.dispatchEvent(new CustomEvent("pif:session-changed"));
}

// ---- Personal preferences: saved to your account when signed in (they follow you across
// devices), otherwise to this browser. Keys are validated server-side (lib/prefs.js). ----
let prefs = {};
const LOCAL_PREFS = "pif_prefs";
function readLocalPrefs() { try { return JSON.parse(localStorage.getItem(LOCAL_PREFS) || "{}"); } catch { return {}; } }
export function getPref(key, fallback = null) { return prefs[key] ?? fallback; }
export async function setPref(key, value) {
  prefs = { ...prefs, [key]: value };
  if (value === null) delete prefs[key];
  if (key === "theme") applyTheme();
  if (key === "density") applyDensity();
  window.dispatchEvent(new CustomEvent("pif:prefs-changed", { detail: { key, value } }));
  if (session.member) {
    try { prefs = await api("/api/prefs", { method: "PUT", body: JSON.stringify({ [key]: value }) }); }
    catch (err) { toast(`Couldn't save that preference: ${err.message}`, { type: "error" }); }
  } else {
    try { localStorage.setItem(LOCAL_PREFS, JSON.stringify(prefs)); } catch { /* private mode */ }
  }
}
// Table density (SET3): "compact" tightens row padding via [data-density] in css/ideas.css.
export function applyDensity() {
  if (prefs.density === "compact") document.documentElement.dataset.density = "compact";
  else delete document.documentElement.dataset.density;
}
// Light / dark / system. "system" leaves it to the device (prefers-color-scheme).
let themeApplied = false;
export function applyTheme() {
  const t = prefs.theme;
  const root = document.documentElement;
  // Crossfade colors on a user-driven switch (not the first paint).
  if (themeApplied && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    root.classList.add("theme-fade");
    setTimeout(() => root.classList.remove("theme-fade"), 260);
  }
  themeApplied = true;
  if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  // Browser/status-bar color follows an explicit in-app choice (the meta tags in index.html
  // follow the device setting otherwise).
  let m = document.getElementById("themeColorOverride");
  if (t === "light" || t === "dark") {
    if (!m) { m = document.createElement("meta"); m.id = "themeColorOverride"; m.name = "theme-color"; document.head.append(m); }
    m.content = t === "light" ? "#f6f7f9" : "#0b0d12";
  } else m?.remove();
}
// "?benchmark=…" for the comparison pages when you've picked your own (else the fund's).
export function benchParam(prefix = "?") {
  const b = prefs.benchmark;
  return b ? `${prefix}benchmark=${encodeURIComponent(b)}` : "";
}
export async function loadSession() {
  try { setSession(await api("/api/auth/session")); } catch { setSession({ member: null }); }
  return session;
}
// The first page waits for this, so it never flashes "Sign in" hints at a signed-in member.
let firstLoad = null;
export function sessionReady() { return (firstLoad ||= loadSession()); }

// A page load routinely asks for the same GET twice at once, e.g. a view's own
// "/api/positions" fetch alongside fundContext()'s, or "/api/alerts" for both the page body
// and the header badge. Sharing one in-flight request for duplicate concurrent GETs halves
// that round-trip cost without caching anything beyond the moment both callers are waiting.
const inflightGets = new Map();

// Plain objects and arrays become JSON text; strings, FormData, Blobs and undefined pass through untouched.
const DEFAULT_GET_TIMEOUT_MS = 30000;
export function jsonBody(body) {
  if (body === null || typeof body !== "object") return body;
  const proto = Object.getPrototypeOf(body);
  return proto === Object.prototype || proto === null || Array.isArray(body) ? JSON.stringify(body) : body;
}

export async function api(path, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  // Identical GETs in flight share one request, unless it has been out for 10s (a Retry must not join a hung one).
  if (method === "GET" && inflightGets.has(path) && Date.now() - inflightGets.get(path).at < 10000) return inflightGets.get(path).promise;
  // boot.js starts the first screen's requests before the modules download; take each one once.
  const early = method === "GET" && window.__pifEarly?.[path];
  if (early) { delete window.__pifEarly[path]; return early.catch(() => api(path, options)); }

  const promise = (async () => {
    // x-pif-app: proves the request came from this app (session cookies alone don't).
    const { idempotencyKey, timeoutMs, ...fetchOptions } = options;
    fetchOptions.body = jsonBody(fetchOptions.body); // a plain object body is JSON-encoded here (was sent as "[object Object]")
    // GETs give up after 30s (pass timeoutMs: 0 to wait longer) so a hung source ends in an error with a Retry, not a spinner.
    const ms = timeoutMs === undefined ? (method === "GET" ? DEFAULT_GET_TIMEOUT_MS : 0) : timeoutMs;
    if (ms && !fetchOptions.signal && typeof AbortSignal !== "undefined" && AbortSignal.timeout) fetchOptions.signal = AbortSignal.timeout(ms);
    const headers = Object.assign({ "Content-Type": "application/json", "x-pif-app": "1" }, options.headers || {});
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey; // a repeat with the same key is not written twice
    let res;
    try { res = await fetch(path, { ...fetchOptions, headers, credentials: "same-origin" }); }
    catch (err) {
      if (err?.name === "TimeoutError" || err?.name === "AbortError") throw Object.assign(new Error("This is taking too long. Try again."), { code: "timeout", status: 0 });
      throw err;
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      // Signed out elsewhere, expired, or deactivated: drop the stale session in the UI.
      if (body.code === "signin_required" && session.member) {
        setSession({ member: null });
        window.dispatchEvent(new CustomEvent("pif:auth-expired"));
      }
      throw Object.assign(new Error(body.error || `Request failed (${res.status})`), { code: body.code, status: res.status, payload: body });
    }
    return res.status === 204 ? null : res.json();
  })();

  if (method === "GET") {
    const entry = { promise, at: Date.now() };
    inflightGets.set(path, entry);
    promise.finally(() => { if (inflightGets.get(path) === entry) inflightGets.delete(path); }).catch(() => {});
  }
  return promise;
}

// One key per user action: the server answers a repeat POST with the same key from the original result.
export const newIdemKey = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);

// Wraps a submit handler: ignores a second submit while the first is in flight, disables the form's buttons until
// it settles, and hands run() a fresh idempotency key for this action (pass it to api() as `idempotencyKey`).
// `scope` is the form or the button that starts the action.
export function guardSubmit(scope, run) {
  let busy = false;
  return async (e) => {
    e?.preventDefault?.();
    if (busy) return;
    busy = true;
    const btns = scope.matches?.("button") ? [scope] : [...scope.querySelectorAll('button:not([type="button"]), button.btn-primary')];
    const was = btns.map((b) => b.disabled);
    btns.forEach((b) => { b.disabled = true; });
    try { return await run(newIdemKey(), e); }
    finally {
      busy = false;
      btns.forEach((b, i) => { if (b.isConnected) b.disabled = was[i]; });
    }
  };
}

// ---- Feedback: toasts (announced via role=status) and an in-app confirm dialog ----

export function toast(message, { type = "info", action, timeout = 5000 } = {}) {
  const region = el("toasts");
  const node = document.createElement("div");
  node.className = `toast toast-${type}`;
  node.setAttribute("role", type === "error" ? "alert" : "status");
  node.innerHTML = `<span>${esc(message)}</span>`;
  if (action) {
    const btn = document.createElement("button");
    btn.className = "btn btn-ghost btn-sm";
    btn.textContent = action.label;
    btn.addEventListener("click", () => {
      action.onClick();
      node.remove();
    });
    node.append(btn);
  }
  const close = document.createElement("button");
  close.className = "toast-close";
  close.setAttribute("aria-label", "Dismiss notification");
  close.textContent = "×";
  close.addEventListener("click", () => node.remove());
  node.append(close);
  region.append(node);
  setTimeout(() => node.remove(), action ? timeout * 2 : timeout);
}

export function confirmAction({ title, body, confirmLabel = "Confirm", danger = false }) {
  return new Promise((resolve) => {
    const dialog = el("confirmDialog");
    el("confirmTitle").textContent = title;
    el("confirmBody").textContent = body || "";
    const ok = el("confirmOk");
    ok.textContent = confirmLabel;
    ok.className = `btn ${danger ? "btn-danger-solid" : "btn-primary"}`;
    const returnFocus = document.activeElement;
    const done = (value) => {
      dialog.removeEventListener("close", onClose);
      ok.removeEventListener("click", onOk);
      dialog.close();
      if (returnFocus?.isConnected) returnFocus.focus();
      resolve(value);
    };
    const onOk = () => done(true);
    const onClose = () => done(false);
    ok.addEventListener("click", onOk);
    dialog.addEventListener("close", onClose);
    dialog.showModal();
    el("confirmCancel").focus();
  });
}

// Ask for one line of text in a dialog (the replacement for the browser's prompt()). Resolves to the
// trimmed text, or null if cancelled. Same look and focus handling as confirmAction.
export function promptAction({ title, body = "", label = "", value = "", confirmLabel = "Save", placeholder = "", multiline = false, maxLength = 500 }) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-labelledby", "promptTitle");
    const field = multiline ? `<textarea name="v" rows="4" maxlength="${maxLength}" placeholder="${esc(placeholder)}"></textarea>` : `<input name="v" maxlength="${maxLength}" autocomplete="off" placeholder="${esc(placeholder)}" />`;
    dialog.innerHTML = `<form method="dialog" novalidate><h2 id="promptTitle">${esc(title)}</h2>${body ? `<p class="muted">${esc(body)}</p>` : ""}
      <label>${esc(label || title)}${field}</label>
      <div class="dialog-actions"><button type="button" class="btn btn-ghost" data-prompt-cancel>Cancel</button><button type="submit" class="btn btn-primary">${esc(confirmLabel)}</button></div></form>`;
    document.body.append(dialog);
    const input = dialog.querySelector("[name=v]");
    input.value = value;
    const returnFocus = document.activeElement;
    let result = null;
    dialog.addEventListener("close", () => { dialog.remove(); if (returnFocus?.isConnected) returnFocus.focus(); resolve(result); });
    dialog.querySelector("form").addEventListener("submit", (e) => { e.preventDefault(); result = input.value.trim(); dialog.close(); });
    dialog.querySelector("[data-prompt-cancel]").addEventListener("click", () => dialog.close());
    dialog.showModal();
    input.focus(); input.select?.();
  });
}

export function requestSignIn() {
  window.dispatchEvent(new CustomEvent("pif:request-signin"));
}

const CAP_REASON = { trade: "Only portfolio managers can do this.", ai: "AI features are turned on per member by an admin. Ask an admin to switch them on for you (Settings > Members).", admin: "Only admins can do this." };

// Shown in place of controls someone can't use, so they know the feature exists and why
// it's off: a Sign in button for visitors, a plain reason for members without the right.
export function lockedHint(text, cap = "member") {
  if (!session.member) {
    return `<p class="locked-hint">${icon("lock", { size: 14 })} ${esc(text)}
      <button type="button" class="btn-link" data-signin>Sign in</button></p>`;
  }
  return `<p class="locked-hint">${icon("lock", { size: 14 })} ${esc(CAP_REASON[cap] || text)}</p>`;
}

// ---- Sortable tables: real <button>s inside <th> with aria-sort ----

// `after` is extra HTML placed after the sort button (e.g. a glossary "?" from term(key, "")),
// since a button can't sit inside another button.
export function sortHeader(key, label, sortState, { align = "", after = "" } = {}) {
  const active = sortState.key === key;
  const ariaSort = active ? (sortState.dir === 1 ? "ascending" : "descending") : "none";
  const arrow = active ? (sortState.dir === 1 ? "↑" : "↓") : "↕";
  const btn = `<button type="button" class="sort-btn" data-sort="${key}">${label}<span class="sort-arrow" aria-hidden="true">${arrow}</span></button>`;
  return `<th scope="col" aria-sort="${ariaSort}" class="${align}">
    ${after ? `<div class="sort-wrap">${btn}${after}</div>` : btn}
  </th>`;
}

export function sortRows(rows, { key, dir }) {
  return [...rows].sort((a, b) => {
    const av = a[key], bv = b[key];
    if (av === null || av === undefined) return 1;
    if (bv === null || bv === undefined) return -1;
    if (typeof av === "string") return av.localeCompare(bv) * dir;
    return (av - bv) * dir;
  });
}

export function bindSort(container, sortState, rerender) {
  container.addEventListener("click", (e) => {
    const btn = e.target.closest(".sort-btn");
    if (!btn || !container.contains(btn)) return;
    const key = btn.dataset.sort;
    sortState.dir = sortState.key === key ? -sortState.dir : (key === "symbol" ? 1 : -1);
    sortState.key = key;
    rerender();
    container.querySelector(`.sort-btn[data-sort="${key}"]`)?.focus();
  });
}

// ---- Cross-page context: what the fund owns / watches (for badges + search suggestions) ----

let contextCache = null;
export async function fundContext(force = false) {
  if (!contextCache || force) {
    const [positions, watchlist] = await Promise.all([
      api("/api/positions").catch(() => []),
      api("/api/watchlist").catch(() => []),
    ]);
    contextCache = {
      positions,
      watchlist,
      owned: new Set(positions.map((p) => p.symbol)),
      watched: new Set(watchlist.map((w) => w.symbol)),
    };
  }
  return contextCache;
}
export function invalidateContext() {
  contextCache = null;
  window.dispatchEvent(new CustomEvent("pif:context-changed"));
}

export function statusBadge(symbol, ctx) {
  if (ctx?.owned.has(symbol)) return `<span class="badge badge-owned">Owned</span>`;
  if (ctx?.watched.has(symbol)) return `<span class="badge badge-watch">Watching</span>`;
  return "";
}

// Recently viewed research pages (per-viewer convenience only).
export function recentTickers() {
  try { return JSON.parse(localStorage.getItem("pif_recent") || "[]"); } catch { return []; }
}
export function pushRecent(symbol) {
  try {
    const list = [symbol, ...recentTickers().filter((s) => s !== symbol)].slice(0, 8);
    localStorage.setItem("pif_recent", JSON.stringify(list));
  } catch { /* storage unavailable, fine */ }
}

// Consistent page header: h2 (router focuses it on navigation), one-line description, actions.
export function pageHead(title, description = "", actions = "") {
  return `<div class="page-head">
    <div>
      <h2>${title}</h2>
      ${description ? `<p class="muted page-desc">${description}</p>` : ""}
    </div>
    ${actions ? `<div class="page-actions">${actions}</div>` : ""}
  </div>`;
}

// Loading state that is announced to screen readers and gives a sense of progress.
export function loading(text) {
  return `<div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>${esc(text)}</div>`;
}

// "Try again" buttons re-run the current page. One delegated listener, because the page's
// content-security-policy doesn't allow inline onclick attributes.
if (typeof document !== "undefined") document.addEventListener("click", (e) => {
  if (e.target.closest?.("[data-retry-page]")) window.dispatchEvent(new HashChangeEvent("hashchange"));
});

export function errorBox(text, retry = true) {
  return `<div class="error-box" role="alert"><p>${esc(text)}</p>
    ${retry ? `<button type="button" class="btn btn-ghost btn-sm" data-retry-page>Try again</button>` : ""}</div>`;
}

// ---- State helpers: skeleton, empty, error, icon. Styles are in ui/states.css. ----
// Content-shaped placeholder. The visible shapes fade in after ~300ms (pure CSS), so a fast
// load never flashes a placeholder. kind: "rows" | "chart" | "cards" | "text".
export function skeleton(kind = "rows", { rows = 4, label = "Loading" } = {}) {
  const n = Math.max(1, Math.min(20, Number(rows) || 4));
  const bar = (cls = "") => `<span class="skeleton-bar ${cls}"></span>`;
  let body;
  if (kind === "chart") body = `<span class="skeleton-block skeleton-chart"></span>`;
  else if (kind === "cards") body = `<div class="skeleton-cards">${Array.from({ length: Math.min(n, 6) }, () => `<span class="skeleton-block skeleton-card"></span>`).join("")}</div>`;
  else if (kind === "text") body = Array.from({ length: n }, (_, i) => bar(i === n - 1 ? "skeleton-short" : "")).join("");
  else body = Array.from({ length: n }, () => `<span class="skeleton-row">${bar("skeleton-w1")}${bar("skeleton-w2")}${bar("skeleton-w3")}</span>`).join("");
  // A visible caption (not only sr-only text) so a grey block reads as "loading", and a second line that appears by itself after 8s.
  return `<div class="skeleton skeleton-${esc(kind)}" role="status"><span class="sr-only">${esc(label)}</span><div class="skeleton-shapes" aria-hidden="true">${body}<span class="skeleton-caption">${esc(label)}<span class="skeleton-slow">. Still working, this is taking longer than usual.</span></span></div></div>`;
}

// Nothing here yet. action is { label, href } (link) or { label, id } (button).
export function emptyState({ icon: name, title, body, action } = {}) {
  const act = !action ? "" : action.href
    ? `<a class="btn btn-ghost btn-sm" href="${esc(action.href)}">${esc(action.label)}</a>`
    : `<button type="button" class="btn btn-ghost btn-sm"${action.id ? ` id="${esc(action.id)}"` : ""}>${esc(action.label)}</button>`;
  return `<div class="empty-state">${name ? `<span class="empty-state-icon">${icon(name, { size: 32 })}</span>` : ""}
    <p class="empty-state-title">${esc(title)}</p>${body ? `<p class="empty-state-body">${esc(body)}</p>` : ""}${act}</div>`;
}

// Failed to load. retryId ties the button to one panel's loader (see bindRetry).
export function errorState({ title = "Couldn't load this", detail, retryId } = {}) {
  return `<div class="error-state" role="alert"><p class="error-state-title">${esc(title)}</p>${detail ? `<p class="error-state-detail">${esc(detail)}</p>` : ""}
    ${retryId ? `<button type="button" class="btn btn-ghost btn-sm" data-retry="${esc(retryId)}">Try again</button>` : ""}</div>`;
}

// Re-runs only this panel's loader (errorBox, by contrast, re-renders the whole page).
export function bindRetry(container, retryId, fn) {
  if (!container) return;
  container.querySelectorAll("[data-retry]").forEach((b) => {
    if (b.dataset.retry === String(retryId)) b.addEventListener("click", () => fn(), { once: true });
  });
}

// Inline SVG from the sprite. Root-relative so it works from any hash route.
export function icon(name, { size = 18, label } = {}) {
  const a11y = label ? `role="img" aria-label="${esc(label)}"` : `aria-hidden="true"`;
  return `<svg class="icon" width="${Number(size) || 18}" height="${Number(size) || 18}" ${a11y} focusable="false"><use href="/icons.svg#i-${esc(name)}"/></svg>`;
}

// Shown at the top of grouped sections (Ideas, Market) so related pages read as one area.
// Items are [href, label] or [href, label, group]; a group name is shown once, before the
// first tab in that group, so long tab bars read as a few clusters.
export function subTabs(items, activeHref) {
  // Items may come from the nav manifest: [href, label, group, desc, also[], segments[]]. A tab is
  // current on its own page and on pages listed in `also`/`segments`; its segments (e.g. Insiders /
  // Short interest / 13F) show as a segmented header, and its one-line description under the strip.
  // Tabs in the "Advanced" group and segments marked `advanced` sit behind an "Advanced" disclosure
  // that opens by itself when you are on one of them.
  const isCur = (it) => it[0] === activeHref || (it[4] || []).includes(activeHref);
  const cur = items.find((it) => it[0] === activeHref) || items.find(isCur);
  const segs = cur?.[5];
  const segLink = (g) => `<a class="seg-btn" href="${g.href}" ${g.desc ? `title="${esc(g.desc)}"` : ""} ${g.href === activeHref ? 'aria-current="page"' : ""}>${esc(g.label)}</a>`;
  const mainSegs = (segs || []).filter((g) => !g.advanced), advSegs = (segs || []).filter((g) => g.advanced);
  const seg = segs?.length > 1 ? `<div class="subtabs-seg seg" role="group" aria-label="${esc(cur[1])} views">${mainSegs.map(segLink).join("")}${advSegs.length ? `<details class="adv-group"${advSegs.some((g) => g.href === activeHref) ? " open" : ""}><summary class="seg-btn">Advanced</summary>${advSegs.map(segLink).join("")}</details>` : ""}</div>` : "";
  const curSeg = segs?.find((g) => g.href === activeHref);
  const desc = curSeg?.desc || cur?.[3];
  const tabLink = (it) => { const [href, label, , tip] = it; return `<a href="${href}" class="subtab" ${tip ? `title="${esc(tip)}"` : ""} ${it === cur ? 'aria-current="page"' : ""}>${label}</a>`; };
  const main = items.filter((it) => it[2] !== "Advanced"), adv = items.filter((it) => it[2] === "Advanced");
  return `<nav class="subtabs" aria-label="Section">
    ${main.map((it, i) => `${it[2] && it[2] !== main[i - 1]?.[2] ? `<span class="subtab-group">${esc(it[2])}</span>` : ""}${tabLink(it)}`).join("")}${adv.length ? `<details class="adv-group"${adv.includes(cur) ? " open" : ""}><summary class="subtab">Advanced</summary>${adv.map(tabLink).join("")}</details>` : ""}
  </nav>${seg}${desc ? `<p class="subtabs-desc muted small">${esc(desc)}</p>` : ""}`;
}

// Minimal, safe Markdown → HTML for AI summaries: text is escaped FIRST, then only headings,
// bullets, bold and paragraphs are re-introduced. No links or raw HTML get through.
export function renderMarkdown(md) {
  const lines = esc(md || "").split(/\r?\n/);
  let html = "", inList = false;
  const inline = (t) => t.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/(^|\W)\*(?!\s)(.+?)\*(?=\W|$)/g, "$1<em>$2</em>");
  for (const line of lines) {
    const bullet = line.match(/^\s*[-*•]\s+(.*)/);
    if (bullet) {
      if (!inList) { html += "<ul>"; inList = true; }
      html += `<li>${inline(bullet[1])}</li>`;
      continue;
    }
    if (inList) { html += "</ul>"; inList = false; }
    const h = line.match(/^(#{1,4})\s+(.*)/);
    if (h) html += `<h4>${inline(h[2])}</h4>`;
    else if (line.trim()) html += `<p>${inline(line)}</p>`;
  }
  if (inList) html += "</ul>";
  return html;
}

// Tabs rendered as links (each tab is deep-linkable) with aria-current on the active one.
export function tabNav(items, activeKey, label = "Sections") {
  return `<nav class="tabnav" aria-label="${esc(label)}">
    ${items.map(([key, href, text]) => `<a href="${href}" class="tabnav-link" ${key === activeKey ? 'aria-current="page"' : ""}>${text}</a>`).join("")}
  </nav>`;
}

// ---- Benchmark picker (presets grouped by category + custom ticker/blend) ----

let benchmarkCatalog = null;
export async function benchmarkPresets() {
  if (!benchmarkCatalog) benchmarkCatalog = (await api("/api/benchmarks")).presets;
  return benchmarkCatalog;
}

// Renders a <select> of presets with a "Custom…" option that reveals a text field accepting
// any ticker (QQQ, ^GSPC) or a blend like "SPY:60,AGG:40". Read the value with readBenchmark().
export function benchmarkPicker(id, current, presets, { label = "Benchmark", disabled = false } = {}) {
  const known = presets.some((g) => g.items.some((i) => i.value === current));
  return `
    <div class="bench-picker" id="${id}">
      <label for="${id}-select">${esc(label)}</label>
      <select id="${id}-select" ${disabled ? "disabled" : ""}>
        ${presets.map((g) => `<optgroup label="${esc(g.group)}">${g.items.map((i) => `<option value="${esc(i.value)}" ${i.value === current ? "selected" : ""}>${esc(i.name)} (${esc(i.value)})</option>`).join("")}</optgroup>`).join("")}
        <option value="__custom" ${known ? "" : "selected"}>Custom ticker or blend…</option>
      </select>
      <input id="${id}-custom" class="${known ? "hidden" : ""}" value="${known ? "" : esc(current)}" placeholder="e.g. VTI or SPY:60,AGG:40" aria-label="Custom benchmark ticker or blend" ${disabled ? "disabled" : ""} />
    </div>`;
}

export function wireBenchmarkPicker(id, onChange) {
  const sel = el(`${id}-select`), input = el(`${id}-custom`);
  if (!sel) return;
  sel.addEventListener("change", () => {
    const custom = sel.value === "__custom";
    input.classList.toggle("hidden", !custom);
    if (custom) input.focus();
    else onChange?.(sel.value);
  });
  input.addEventListener("change", () => input.value.trim() && onChange?.(input.value.trim().toUpperCase()));
}

export function readBenchmark(id) {
  const sel = el(`${id}-select`);
  return sel.value === "__custom" ? el(`${id}-custom`).value.trim().toUpperCase() : sel.value;
}
