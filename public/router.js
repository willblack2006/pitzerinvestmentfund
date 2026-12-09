import { sessionReady, getPref, currentMember } from "./shared.js";
import { ROUTE_FILES } from "./routes.d/index.js";

function parseHash() {
  // "#/screen?sector=Energy" routes as "#/screen": the query is for the page, not the route.
  const hash = location.hash.replace(/^#/, "").split("?")[0] || "/";
  return hash.split("/").filter(Boolean);
}

function matchRoute(routes, segments) {
  for (const [pattern, handler] of routes) {
    const patternParts = pattern.split("/").filter(Boolean);
    if (patternParts.length !== segments.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < patternParts.length; i++) {
      if (patternParts[i].startsWith(":")) {
        params[patternParts[i].slice(1)] = decodeURIComponent(segments[i]);
      } else if (patternParts[i] !== segments[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return { handler, params };
  }
  return null;
}

// Which top-level nav section a route belongs to (each section groups several pages).
const SECTION_OF = {
  today: "today",
  "": "portfolio",
  performance: "portfolio",
  risk: "portfolio",
  allocation: "portfolio",
  transactions: "portfolio",
  dividends: "portfolio",
  alerts: "portfolio",
  factors: "portfolio",
  research: "research",
  screener: "ideas",
  watchlist: "ideas",
  pitches: "ideas",
  "track-record": "ideas",
  "forced-sellers": "ideas",
  paper: "ideas",
  macro: "market",
  insiders: "market",
  "short-interest": "market",
  backtest: "market",
  "13f": "market",
  calendar: "market",
  "index-radar": "market",
  congress: "market",
  settings: "settings",
  account: "settings",
  notes: "settings",
  chat: "settings",
  inbox: "settings",
  members: "settings",
  agents: "agents",
};

const SITE = "Pitzer Investment Fund";

// "feed/:tab?" -> ["/feed", "/feed/:tab"]: each optional segment adds one more pattern.
export function expandPattern(pattern) {
  const parts = String(pattern).split("/").filter(Boolean);
  const out = [];
  const required = [];
  let i = 0;
  for (; i < parts.length && !parts[i].endsWith("?"); i++) required.push(parts[i]);
  out.push("/" + required.join("/"));
  const acc = [...required];
  for (; i < parts.length; i++) { acc.push(parts[i].replace(/\?$/, "")); out.push("/" + acc.join("/")); }
  return out;
}

// Loads public/routes.d/* entries into the route map and SECTION_OF (see routes.d/index.js).
// Routes already in the app's own map win, so a registry file can't hijack an existing page.
async function loadRegistryRoutes(routes) {
  const loaded = await Promise.allSettled(ROUTE_FILES.map((f) => import(`./routes.d/${f}`)));
  loaded.forEach((r, i) => {
    if (r.status !== "fulfilled") { console.warn(`[router] routes.d/${ROUTE_FILES[i]} failed to load`, r.reason); return; }
    const entries = [].concat(r.value.default || []);
    for (const e of entries) {
      if (!e || !e.pattern || typeof e.load !== "function") { console.warn(`[router] routes.d/${ROUTE_FILES[i]} has a bad entry`); continue; }
      for (const p of expandPattern(e.pattern)) {
        if (routes.some(([existing]) => existing === p)) continue;
        routes.push([p, e.load]);
      }
      const first = String(e.pattern).split("/").filter(Boolean)[0] || "";
      if (e.section && !(first in SECTION_OF)) SECTION_OF[first] = e.section;
    }
  });
}

// The per-render wrapper (display: contents, so layout is unchanged).
export function makeRoot(doc = document) {
  const root = doc.createElement("div");
  root.className = "view-root";
  return root;
}

export function initRouter(routeMap) {
  const routes = Object.entries(routeMap);
  const registryReady = loadRegistryRoutes(routes).catch((err) => console.warn("[router] route registry failed", err));
  const view = document.getElementById("view");
  const announcer = document.getElementById("routeAnnouncer");
  let firstRender = true;
  let renderToken = 0;

  async function render() {
    const token = ++renderToken;
    await sessionReady(); // know who's signed in before the first page draws
    await registryReady; // routes from public/routes.d/
    // Your start page: opening the app's bare address goes to Today if you chose that.
    if (firstRender && !location.hash.replace(/^#\/?/, "") && ["today", "cockpit"].includes(getPref("startPage"))) {
      location.replace(`#/${getPref("startPage")}`);
      return;
    }
    const segments = parseHash();
    // Members only: a signed-out visitor sees the landing view on every route except the
    // invite / join links, which are how they get an account.
    if (!currentMember() && !["join", "invite"].includes(segments[0])) {
      document.querySelectorAll("[data-section]").forEach((a) => { a.classList.remove("active"); a.removeAttribute("aria-current"); });
      const { mountLanding } = await import("./views/landing.js");
      if (token !== renderToken) return;
      mountLanding(view);
      document.title = `Members only · ${SITE}`;
      focusHeading();
      return;
    }
    const match = matchRoute(routes, segments);
    const section = SECTION_OF[segments[0] || ""];

    document.querySelectorAll("[data-section]").forEach((a) => {
      const active = a.dataset.section === section;
      a.classList.toggle("active", active);
      if (active) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });

    if (!match) {
      document.title = `Page not found · ${SITE}`;
      view.innerHTML = `
        <div class="page-head"><h2 tabindex="-1">Page not found</h2></div>
        <p class="muted page-pad">That link doesn't match any page. Try
          <a href="#/">Portfolio</a>, <a href="#/research">Research</a>, or <a href="#/screener">Ideas</a>.</p>`;
      focusHeading();
      return;
    }

    // Each render mounts into its own wrapper. A slow view from an earlier navigation keeps
    // writing into its (now detached) wrapper, so it can't overwrite the page now showing.
    const root = makeRoot();
    view.replaceChildren(root);
    view.setAttribute("aria-busy", "true");
    try {
      const handler = await loadHandler(match.handler);
      if (token !== renderToken) return; // user navigated away while the view's code was loading
      // Title up front too, so anything reading it mid-load (notes, chat snapshots) sees this page.
      const early = typeof handler.title === "function" ? handler.title(match.params) : handler.title;
      if (early) document.title = `${early} · ${SITE}`;
      await handler.mount(root, match.params, { isCurrent: () => token === renderToken });
    } catch (err) {
      if (token !== renderToken) return;
      view.replaceChildren(root);
      root.innerHTML = `<div class="page-head"><h2 tabindex="-1">Something went wrong</h2></div>
        <p class="error">Failed to load this page: ${String(err.message).replace(/[<>&]/g, "")}</p>`;
    }
    if (token !== renderToken) return; // user navigated away mid-load
    view.setAttribute("aria-busy", "false");

    const handler = moduleCache.get(match.handler);
    const title = typeof handler?.title === "function" ? handler.title(match.params) : handler?.title;
    document.title = title ? `${title} · ${SITE}` : SITE;
    // On phones the tab bars scroll sideways; keep the current tab visible.
    for (const a of view.querySelectorAll(".subtabs [aria-current], .tabnav [aria-current]")) {
      const bar = a.parentElement, b = bar.getBoundingClientRect(), t = a.getBoundingClientRect();
      bar.scrollLeft += t.left - b.left - (b.width - t.width) / 2;
    }
    window.dispatchEvent(new Event("pif:route-rendered")); // app.js refreshes tab-bar fades
    focusHeading();
  }

  // Route modules are dynamic imports (for code-splitting); resolve each loader once and
  // reuse the module after that, since a repeat dynamic import() is already cached by the
  // browser but still costs a microtask round trip we'd rather skip.
  const moduleCache = new Map();
  async function loadHandler(loader) {
    if (!moduleCache.has(loader)) moduleCache.set(loader, await loader());
    return moduleCache.get(loader);
  }

  // Move focus to the new page's heading so keyboard and screen-reader users land on the
  // content (not left at the top of the document) and hear which page loaded.
  // Exactly one level-1 heading per view (A11Y-3). Pages title themselves with an h2 (the topbar is
  // the h1-less shell): promote the first h2 with aria-level, or, when the page has no heading yet,
  // add a visually hidden h1 with the page name. Re-run as the view fills in, so a title that
  // arrives after the data does replaces the placeholder.
  function ensureH1() {
    const real = view.querySelector("h1:not([data-auto-h1]), [role=heading][aria-level='1']");
    const auto = view.querySelector("h1[data-auto-h1]");
    const h2 = view.querySelector("h2");
    if (real) { auto?.remove(); return; }
    if (h2) { auto?.remove(); h2.setAttribute("aria-level", "1"); return; }
    if (auto) return;
    const root = view.querySelector(".view-root") || view;
    const name = (document.title || "").split(" · ")[0] || SITE;
    const h = document.createElement("h1");
    h.className = "sr-only";
    h.dataset.autoH1 = "";
    h.tabIndex = -1;
    h.textContent = name;
    root.prepend(h);
  }
  let h1Timer = null;
  new MutationObserver(() => { clearTimeout(h1Timer); h1Timer = setTimeout(ensureH1, 120); }).observe(view, { childList: true, subtree: true });

  function focusHeading() {
    ensureH1();
    if (firstRender) { firstRender = false; return; }
    const h = view.querySelector("h2") || view.querySelector("h1[data-auto-h1]");
    if (h) {
      h.setAttribute("tabindex", "-1");
      h.focus({ preventScroll: true });
      announcer.textContent = h.textContent.trim();
    } else {
      view.focus({ preventScroll: true });
    }
    window.scrollTo({ top: 0 });
  }

  window.addEventListener("hashchange", render);
  render();
  return { rerender: render };
}
