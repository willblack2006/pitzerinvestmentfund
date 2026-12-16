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
  const nav = await import("../public/nav.js");
  const { SECTIONS } = nav;
  assert.deepEqual(SECTIONS.map((s) => s.label), ["Today", "Portfolio", "Research", "Ideas", "Market", "Agents"]);
  const n = (k) => SECTIONS.find((s) => s.key === k).tabs.map((t) => t.label);
  assert.deepEqual(n("portfolio"), ["Holdings", "Performance", "Risk", "Allocation & policy", "Transactions"]);
  assert.deepEqual(n("ideas"), ["Screen", "Watchlists", "Pitches", "Track record", "Paper trading"]);
  assert.deepEqual(n("market"), ["Overview", "Macro & calendar", "Smart-money signals", "Labs"]);
  // Labs is jargon: it sits in the Advanced group of the strip, last.
  assert.deepEqual(nav.tabsFor("market").map((t) => t[1]), ["Overview", "Macro & calendar", "Smart-money signals", "Labs"]);
  assert.equal(nav.tabsFor("market").find((t) => t[1] === "Labs")[2], "Advanced");
  assert.deepEqual(n("research"), ["Lookup", "Compare", "Theses", "Notes"]);
  assert.deepEqual(n("agents"), ["Ask PIF (AI)", "Briefs", "Approvals", "Runs", "More agent tools", "Stats", "Events"]);
  // Members see Ask / Briefs / Approvals and the tools entry; admins also get Runs, plus Stats and Events under Advanced.
  const labels = (v) => nav.tabsFor("agents", v).map((t) => t[1]);
  assert.deepEqual(labels({ ai: true, admin: false }), ["Ask PIF (AI)", "Briefs", "Approvals", "More agent tools"]);
  assert.deepEqual(labels({ ai: true, admin: true }), ["Ask PIF (AI)", "Briefs", "Approvals", "Runs", "More agent tools", "Stats", "Events"]);
  assert.deepEqual(labels({ ai: false, admin: false }), []);
  const tools = nav.SECTIONS.find((s) => s.key === "agents").tabs.find((t) => t.label === "More agent tools");
  assert.deepEqual(tools.segments.map((g) => g.label), ["Overview", "Workflows", "Templates", "Create agent", "Teams", "Team agents", "Team feed", "Shared memory"]);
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
  // (Two-part keys like agents/memory go through a `:tab` pattern on purpose; the redirect runs first.)
  for (const from of Object.keys(nav.REDIRECTS).filter((k) => !k.includes("/"))) assert.ok(!resolves(nav, patterns, `#/${from}`), `#/${from} is a real route`);
});

test("every old agent, memory, cockpit and screener hash still lands on a real page (nav simplification)", async () => {
  const { nav, patterns } = await registeredPatterns();
  // Merged memory browsers: both old hashes go to #/memory and keep their query.
  assert.equal(nav.redirectFor("#/agent-memory"), "#/memory");
  assert.equal(nav.redirectFor("#/agent-memory?table=blackboard"), "#/memory");
  assert.equal(nav.redirectFor("#/agents/memory"), "#/memory");
  assert.equal(nav.redirectFor("#/memory"), null);
  assert.equal(nav.redirectFor("#/agents/ask"), null);
  assert.equal(nav.redirectFor("#/agents/runs/12"), null);
  // Pages that moved under "More agent tools" or Advanced keep their addresses.
  for (const h of ["#/agents", "#/agents/ask", "#/agents/briefs", "#/agents/approvals", "#/agents/activity", "#/agents/stats", "#/agents/events",
    "#/agents/desk", "#/agents/gallery", "#/agents/new", "#/agents/teams", "#/agents/directory", "#/agents/feed", "#/agents/runs/12",
    "#/feed", "#/memory", "#/memory/AAPL", "#/cockpit", "#/screen", "#/screener", "#/forced-sellers", "#/index-radar", "#/backtest", "#/convergence",
    "#/signals/matrix", "#/name-matches", "#/theses", "#/data-health"]) assert.ok(resolves(nav, patterns, h) || nav.redirectFor(h), h);
  // The old memory browser view is gone from e6.js and its route is not registered.
  const routes = fs.readFileSync(path.join(pub, "routes.d", "e6.js"), "utf8");
  assert.doesNotMatch(routes, /pattern:\s*"agent-memory"/);
});

test("Advanced group, plain names and gating truth (nav simplification)", async () => {
  const nav = await import("../public/nav.js");
  const adv = [];
  for (const s of nav.SECTIONS) for (const t of s.tabs) { if (t.advanced) adv.push(t.label); for (const g of t.segments || []) if (g.advanced) adv.push(g.label); }
  for (const l of ["Labs", "Signal matrix", "Convergence", "Events", "Stats", "Forced sellers"]) assert.ok(adv.includes(l), l);
  assert.ok(nav.ACCOUNT_ITEMS.find((a) => a.label === "Name matches").advanced);
  // Advanced pages stay in the palette.
  const hrefs = new Set(nav.paletteEntries().map((e) => e[1]));
  for (const h of ["#/index-radar", "#/signals/matrix", "#/convergence", "#/agents/events", "#/agents/stats", "#/forced-sellers", "#/name-matches"]) assert.ok(hrefs.has(h), h);
  // Cockpit is "Fund summary" under Portfolio; the second screener is "Peer ideas".
  const port = nav.SECTIONS.find((s) => s.key === "portfolio").tabs.find((t) => t.label === "Holdings");
  assert.ok(port.segments.some((g) => g.href === "#/cockpit" && g.label === "Fund summary"));
  const screen = nav.SECTIONS.find((s) => s.key === "ideas").tabs[0];
  assert.ok(screen.segments.some((g) => g.href === "#/screener" && g.label === "Peer ideas"));
  assert.ok(!JSON.stringify(nav.SECTIONS).includes("Cockpit summary"));
  // Theses is open to every member (the view is), so it is not AI-gated in the nav.
  const theses = nav.SECTIONS.find((s) => s.key === "research").tabs.find((t) => t.label === "Theses");
  assert.ok(!theses.ai);
  assert.ok(nav.moreSheetHtml({ ai: false }).includes("Theses"));
  const names = JSON.stringify(nav.SECTIONS);
  for (const old of ["Gallery", "Research desk", "Memory browser"]) assert.ok(!names.includes(`"label":"${old}"`), old);
});

test("sections, bell, account menu and phone More sheet", async () => {
  const nav = await import("../public/nav.js");
  const html = nav.primaryNavHtml();
  for (const l of ["Today", "Portfolio", "Research", "Ideas", "Market", "Agents", "More"]) assert.match(html, new RegExp(`>${l}</`));
  assert.match(html, /href="#\/screen"[^>]*data-section="ideas"/);
  assert.match(html, /id="agentsNav"[^>]*data-requires="ai"/);
  assert.deepEqual(nav.BELL.map((b) => b.label), ["Needs you", "Notifications"]);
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
