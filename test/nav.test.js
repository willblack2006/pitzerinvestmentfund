// PR-11: one nav manifest feeds the nav, tab strips and the command palette.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const pub = path.join(__dirname, "..", "public");

async function registeredPatterns() {
  const nav = await import("../public/nav.js");
  const { ROUTES } = await import("../public/routeMap.js");
  const { ROUTE_FILES } = await import("../public/routes.d/index.js");
  const patterns = Object.keys(ROUTES).map((p) => p);
  // Some registry files import browser-only modules at the top, so read their patterns from the source.
  for (const f of ROUTE_FILES) {
    const src = fs.readFileSync(path.join(pub, "routes.d", f), "utf8");
    for (const m of src.matchAll(/pattern:\s*"([^"]+)"/g)) patterns.push(...nav.expandPattern(m[1]));
  }
  return { nav, patterns };
}
const resolves = (nav, patterns, hash) => patterns.some((p) => nav.matchesPattern(p, nav.hashSegments(hash)));

test("every hash in the nav manifest resolves to a registered route (UX-01)", async () => {
  const { nav, patterns } = await registeredPatterns();
  const missing = nav.allHashes().filter((h) => !resolves(nav, patterns, h));
  assert.deepEqual(missing, []);
});

test("every palette page comes from the manifest, and none is hardcoded in commandPalette.js (UX-13)", async () => {
  const { nav, patterns } = await registeredPatterns();
  const all = new Set(nav.allHashes());
  const entries = nav.paletteEntries();
  assert.ok(entries.length > 30);
  for (const [name, href] of entries) {
    assert.ok(all.has(href), `${name} -> ${href} is not in the manifest`);
    assert.ok(resolves(nav, patterns, href), `${name} -> ${href} has no route`);
  }
  // Every tab and segment is findable, and the pages the old palette lacked are there now.
  const hrefs = new Set(entries.map((e) => e[1]));
  for (const h of ["#/congress", "#/short-interest", "#/backtest", "#/index-radar", "#/forced-sellers", "#/learn", "#/glossary", "#/theses", "#/data-health", "#/inbox", "#/alerts"]) assert.ok(hrefs.has(h), h);
  const src = fs.readFileSync(path.join(pub, "commandPalette.js"), "utf8");
  assert.match(src, /paletteEntries\(\)/);
  assert.doesNotMatch(src, /\["[^"]+",\s*"#\//, "no hardcoded [name, hash] pages");
});

test("top-level nav is six sections with the agreed tab counts (D5)", async () => {
  const { SECTIONS } = await import("../public/nav.js");
  assert.deepEqual(SECTIONS.map((s) => s.label), ["Today", "Portfolio", "Research", "Ideas", "Market", "Agents"]);
  const n = (k) => SECTIONS.find((s) => s.key === k).tabs.map((t) => t.label);
  assert.deepEqual(n("portfolio"), ["Holdings", "Performance", "Risk", "Allocation & policy", "Transactions"]);
  assert.deepEqual(n("ideas"), ["Screener", "Watchlists", "Pitches", "Track record", "Paper trading"]);
  assert.deepEqual(n("market"), ["Overview", "Macro & calendar", "Smart-money signals", "Labs"]);
  assert.deepEqual(n("research"), ["Lookup", "Compare", "Theses", "Notes"]);
  assert.deepEqual(n("agents"), ["Ask PIF (AI)", "Runs", "Agents", "Approvals"]);
  // Nav lands on the first tab of its section (UX-04).
  for (const s of SECTIONS) assert.equal(s.href, s.tabs[0].href, s.key);
  assert.equal(SECTIONS.find((s) => s.key === "ideas").href, "#/screen");
  assert.equal(SECTIONS.find((s) => s.key === "market").href, "#/market");
  // Every tab has a one-line description (UX-15).
  for (const s of SECTIONS) for (const t of s.tabs) assert.ok(t.desc && t.desc.length < 140 && !t.desc.includes("\n"), t.label);
});

test("old and renamed hashes redirect to a real page; briefing is folded into Today", async () => {
  const { nav, patterns } = await registeredPatterns();
  assert.equal(nav.redirectFor("#/briefing"), "#/today");
  assert.equal(nav.redirectFor("#/today"), null);
  for (const to of Object.values(nav.REDIRECTS)) assert.ok(resolves(nav, patterns, to), to);
  // Nothing redirects from a hash that is itself a real route (that would hide the page).
  for (const from of Object.keys(nav.REDIRECTS)) assert.ok(!resolves(nav, patterns, `#/${from}`), `#/${from} is a real route`);
});

test("sections, bell, account menu and phone More sheet", async () => {
  const nav = await import("../public/nav.js");
  const html = nav.primaryNavHtml();
  for (const l of ["Today", "Portfolio", "Research", "Ideas", "Market", "Agents", "More"]) assert.match(html, new RegExp(`>${l}</`));
  assert.match(html, /href="#\/screen"[^>]*data-section="ideas"/);
  assert.match(html, /id="agentsNav"[^>]*data-requires="ai"/);
  assert.deepEqual(nav.BELL.map((b) => b.label), ["Needs attention", "Notifications"]);
  const more = nav.moreItems().map((i) => i.label);
  for (const l of ["Market", "Agents", "Notes", "Theses", "Start here", "Glossary", "Settings"]) assert.ok(more.includes(l), l);
  assert.ok(!nav.moreSheetHtml({ ai: false }).includes("Agents"));
  const admin = nav.ACCOUNT_ITEMS.filter((a) => a.group === "admin").map((a) => a.label);
  assert.deepEqual(admin, ["AI spending", "Data health", "Name matches"]);
  const index = fs.readFileSync(path.join(pub, "index.html"), "utf8");
  assert.doesNotMatch(index, /class="nav-link/, "nav links are generated from nav.js");
  assert.doesNotMatch(index, /id="alertsLink"/, "one bell");
  assert.match(index, /aria-label="Club chat \(members\)"/);
  assert.doesNotMatch(index, /i-users/);
});

test("section tab strips come from the manifest", async () => {
  const nav = await import("../public/nav.js");
  const { PORTFOLIO_TABS } = await import("../public/views/portfolioTabs.js");
  assert.equal(PORTFOLIO_TABS.length, 5);
  assert.deepEqual(PORTFOLIO_TABS.map((t) => t[0]), nav.tabsFor("portfolio").map((t) => t[0]));
  for (const f of ["screener.js", "insiders.js"]) assert.match(fs.readFileSync(path.join(pub, "views", f), "utf8"), /tabsFor\(/);
  // Factors and Dividends are segments of Performance and Holdings, so those pages highlight their parent tab.
  const perf = PORTFOLIO_TABS.find((t) => t[0] === "#/performance");
  assert.ok(perf[4].includes("#/factors"));
  assert.ok(PORTFOLIO_TABS.find((t) => t[0] === "#/")[4].includes("#/dividends"));
});
