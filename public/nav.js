// One manifest for the app's navigation (repolish PR-11). The header/sidebar nav, the phone "More"
// sheet, every section's tab strip, the account menu and the command palette are all generated
// from this file, so a page can't be in one and missing from another. Pure data and helpers:
// no DOM access, so tests can import it.
//
// Tab fields: label, href, desc (one line, shown as a tooltip and under the tab strip),
// kw (palette keywords), also (other hashes that highlight this tab), segments (a segmented
// header shown on every page of the group: [{href,label,desc,kw}], the first is the tab itself),
// ai (members with AI access only), admin (admins only), more (listed in the phone More sheet),
// advanced (jargon or specialist pages: tucked into an "Advanced" group in the tab strip and
// segment bar, still in the palette and reachable by direct link).

const T = (label, href, desc, kw = "", extra = {}) => ({ label, href, desc, kw, ...extra });

export const SECTIONS = [
  {
    key: "today", label: "Today", icon: "calendar", href: "#/today",
    tabs: [T("Today", "#/today", "How the fund and the market moved, what is new, and what is waiting for a decision.", "briefing news markets daily movers morning")],
  },
  {
    key: "portfolio", label: "Portfolio", icon: "briefcase", href: "#/",
    tabs: [
      T("Holdings", "#/", "Every position with price, weight, gain and cap checks.", "positions gains", {
        segments: [
          { href: "#/", label: "Positions" },
          { href: "#/cockpit", label: "Fund summary", desc: "The whole fund at a glance: value, day move, attribution and what changed.", kw: "cockpit attribution dashboard fund summary" },
          { href: "#/dividends", label: "Dividends", desc: "Dividend income received and expected for the next 12 months.", kw: "income yield payout" },
          { href: "#/data-trust", label: "Data trust", desc: "Where each key number comes from, when it is from, and whether it is fresh, stale or missing.", kw: "freshness stale source as of provenance badges" },
          { href: "#/reports", label: "Reports", desc: "Printable fund report, a one-pager per holding, and the semester or annual review pack.", kw: "report pdf print csv export one-pager pack semester annual" },
          { href: "#/review-queue", label: "Review queue", desc: "Holdings ordered by how much they need a review: time since review, drawdown, thesis staleness and upcoming earnings.", kw: "review stale drawdown queue coverage" },
        ],
      }),
      T("Performance", "#/performance", "Fund return against benchmarks, with rolling windows and attribution.", "returns benchmark twr", {
        segments: [
          { href: "#/performance", label: "Returns" },
          { href: "#/factors", label: "Factors", desc: "Style exposures (value, growth, momentum, size) of the holdings.", kw: "style exposure value growth momentum" },
          { href: "#/fama-french", label: "Fama-French", desc: "Regress the fund's returns on market, size, value and momentum factors: betas, alpha and R-squared.", kw: "regression alpha beta factor model french" },
        ],
      }),
      T("Risk", "#/risk", "Drawdown, beta, volatility and how much the fund could lose.", "drawdown beta var volatility"),
      T("Allocation & policy", "#/allocation", "Sector and position weights checked against the fund's policy limits.", "sectors limits caps ips", {
        segments: [
          { href: "#/allocation", label: "Allocation" },
          { href: "#/rebalance", label: "Targets & rebalance", desc: "Target weights, drift and suggested whole-share trades. Nothing is placed automatically.", kw: "targets drift rebalance" },
          { href: "#/rebalance/calendar", label: "Cash & drift calendar", desc: "Expected dividends, projected cash and the dates drift would cross the threshold.", kw: "dividends cash projection drift dates" },
          { href: "#/rebalance/whatif", label: "What-if", desc: "Try hypothetical buys and sells in memory: new weights, sector weights, cap and policy checks. Nothing is saved.", kw: "sandbox hypothetical scenario" },
          { href: "#/rebalance/liquidity", label: "Liquidity", desc: "Days to sell each holding at a share of average daily volume.", kw: "volume days to liquidate illiquid" },
        ],
      }),
      T("Transactions", "#/transactions", "The ledger of buys, sells, dividends and cash movements.", "trades cash ledger record"),
    ],
  },
  {
    key: "research", label: "Research", icon: "doc", href: "#/research",
    tabs: [
      T("Lookup", "#/research", "Open any ticker: price, financials, filings, valuation and the fund's own notes.", "ticker lookup company search"),
      T("Compare", "#/compare", "Two to five tickers side by side: price, valuation and quality.", "side by side peers chart"),
      T("Theses", "#/theses", "The fund's investment theses, each with the pillars it depends on.", "thesis pillars tracking", {
        more: true,
        segments: [
          { href: "#/theses", label: "Theses" },
          { href: "#/thesis-drift", label: "KPI drift", desc: "Each thesis KPI's latest value against what the thesis expected, with drift flags.", kw: "kpi drift expected thesis metric breach" },
        ],
      }),
      T("Notes", "#/notes", "Your private notes and the ones shared with the club.", "notes memo journal", { more: true }),
    ],
  },
  {
    key: "ideas", label: "Ideas", icon: "crosshair", href: "#/screen",
    tabs: [
      T("Screen", "#/screen", "Find stocks: starts on a Value screen, or clear it to see every listed US stock. Add filters, sort any column, open a ticker.", "screen filter stocks discovery", {
        also: ["#/screener", "#/forced-sellers", "#/screen-watch", "#/screen-watch/alerts", "#/screen-watch/backtest", "#/screen-watch/heatmap"],
        segments: [
          { href: "#/screen", label: "Screen", desc: "Starts on a ready-made Value screen. Clear the filters (or press Show all stocks) to see every listed US stock." },
          { href: "#/screener", label: "Peer ideas", desc: "Companies that competitors-of-holdings lists point to (peers of what the fund owns).", kw: "discovery peers competitors candidates related to our holdings" },
          { href: "#/screen-watch", label: "What changed", desc: "Entries and exits for saved screens and the biggest moves in holdings over the last week, from the stored daily history.", kw: "weekly changes entered left screen history" },
          { href: "#/screen-watch/alerts", label: "Screen alerts", desc: "Get a bell when a stock enters or leaves a saved screen, or when P/E, price, market cap or volume crosses a level.", kw: "alert notify threshold field change rule" },
          { href: "#/screen-watch/heatmap", label: "Earnings revisions", desc: "Change in implied trailing EPS and P/E for holdings, from the stored daily history.", kw: "revision heatmap eps estimate" },
          { href: "#/screen-watch/backtest", label: "Screen backtest", desc: "Run a saved screen on past daily snapshots and compare forward returns with the market (short history, survivorship caveats).", kw: "backtest forward returns point in time" },
          { href: "#/forced-sellers", label: "Forced sellers", desc: "Stocks under pressure from index changes, spin-offs or fund redemptions.", kw: "forced selling index deletion spin-off", advanced: true },
        ],
      }),
      T("Watchlists", "#/watchlist", "The fund's lists and your own: follow tickers and see how they move.", "lists follow watch"),
      T("Pitches", "#/pitches", "Stock pitches the club is voting on, and the decisions made.", "votes pitch proposals", {
        segments: [
          { href: "#/pitches", label: "Pitches" },
          { href: "#/meetings", label: "Meetings", desc: "Weekly meeting agenda built from pitches to vote on, earnings, policy breaches and open actions, with minutes, votes and action items. Printable.", kw: "meeting agenda minutes actions weekly" },
          { href: "#/pipeline", label: "Idea pipeline", desc: "Ideas move from idea to researching, pitch drafted, voted, then owned or passed. Every move is logged.", kw: "kanban stages funnel ideas" },
          { href: "#/coverage", label: "Coverage", desc: "Who covers which holding and when it was last reviewed. Uncovered and stale holdings are highlighted.", kw: "analyst coverage matrix stale reviewed sector" },
          { href: "#/journal", label: "Decision journal", desc: "What we expected when we traded or voted, the review date, and what actually happened.", kw: "decisions expected outcome review results" },
        ],
      }),
      T("Track record", "#/track-record", "How past pitches did against what actually happened.", "scorecard results"),
      T("Paper trading", "#/paper", "The paper-trading season: practice portfolios and the leaderboard.", "season leaderboard practice"),
    ],
  },
  {
    key: "market", label: "Market", icon: "trending-up", href: "#/market",
    tabs: [
      T("Overview", "#/market", "Sector breadth and the biggest movers across the whole market.", "market sectors movers breadth"),
      T("Macro & calendar", "#/macro", "Rates, inflation, growth and the dates that move markets.", "rates fed economy earnings calendar", {
        segments: [
          { href: "#/macro", label: "Macro backdrop" },
          { href: "#/calendar", label: "Calendar", desc: "Earnings, ex-dividend dates and economic releases for the fund's names.", kw: "earnings dates events" },
          { href: "#/earnings-week", label: "Earnings week", desc: "Holdings and watchlist names reporting in the next 7 days: position, last results, price reaction history and thesis KPIs. Printable.", kw: "earnings pack preview reaction print" },
        ],
      }),
      T("Smart-money signals", "#/insiders", "What insiders, short sellers, big funds and Congress are doing in the fund's names.", "signals insiders form 4 smart money", {
        segments: [
          { href: "#/insiders", label: "Insiders", desc: "Open-market buys and sales by company insiders (SEC Form 4).", kw: "form 4 insider activity" },
          { href: "#/short-interest", label: "Short interest", desc: "Crowded shorts: high days-to-cover and rising short interest.", kw: "shorts days to cover squeeze" },
          { href: "#/13f", label: "13F tracker", desc: "What large managers bought and sold last quarter (SEC 13F filings).", kw: "managers funds holdings 13f" },
          { href: "#/congress", label: "Congress trades", desc: "Stock trades disclosed by members of Congress (weak evidence, for research only).", kw: "senate house politicians" },
          { href: "#/convergence", label: "Convergence", desc: "Tickers where insiders, Congress and 13F filers moved the same way, ranked with the evidence.", kw: "smart money agree overlap insiders congress 13f", advanced: true },
          { href: "#/signals/matrix", label: "Signal matrix", desc: "Holdings by signals in one heatmap.", kw: "signals heatmap holdings", advanced: true },
        ],
      }),
      T("Labs", "#/index-radar", "Experiments: which names could join the S&P 500, and a strategy backtester.", "labs index radar backtest backtester tools", {
        advanced: true,
        segments: [
          { href: "#/index-radar", label: "Index radar", desc: "Holdings and watchlist names screened against S&P 500 inclusion criteria.", kw: "s&p 500 inclusion" },
          { href: "#/backtest", label: "Backtester", desc: "Test a screening rule against past data.", kw: "backtest strategy history" },
        ],
      }),
    ],
  },
  {
    key: "agents", label: "Agents", icon: "users", href: "#/agents/ask", ai: true,
    tabs: [
      T("Ask PIF (AI)", "#/agents/ask", "Your conversations with PIF's AI assistant, with sources. The Ask PIF button opens the same chat.", "ask chat history threads conversations ai", { ai: true }),
      T("Briefs", "#/agents/briefs", "Reports the research agents wrote, each with its sources.", "briefs reports filings earnings", { ai: true }),
      T("Approvals", "#/agents/approvals", "Agent proposals waiting for a member's decision.", "proposals approve", { ai: true }),
      T("Runs", "#/agents/activity", "Every agent run with what it cost and what it found. Open a run to see its step-by-step trace.", "activity runs spend cost trace", { ai: true, admin: true }),
      T("More agent tools", "#/agents", "Workflows, templates, teams, the agent builder, the team feed and shared memory.", "agents home overview builder desk gallery teams directory memory feed workflows templates", {
        ai: true, also: ["#/agents/feed"],
        segments: [
          { href: "#/agents", label: "Overview", desc: "What needs you, what is running now, your agents and the team's." },
          { href: "#/agents/desk", label: "Workflows", desc: "Compare, what-if and meeting prep workflows.", kw: "desk research desk compare what-if meeting prep ideas" },
          { href: "#/agents/gallery", label: "Templates", desc: "Ready-made agent templates.", kw: "gallery templates" },
          { href: "#/agents/new", label: "Create agent", desc: "Build a new research agent from a template.", kw: "builder new build automation" },
          { href: "#/agents/teams", label: "Teams", desc: "Groups of agents that work on one question together.", kw: "teams multi-agent" },
          { href: "#/agents/directory", label: "Team agents", desc: "Agents the club members built.", kw: "directory team agents" },
          { href: "#/feed", label: "Team feed", desc: "Activity from agents and members.", kw: "team feed activity" },
          { href: "#/memory", label: "Shared memory", desc: "What the agents and members remember, with the handoffs agents pass to each other. Search, add, pin or retract.", kw: "memory dossier remembered blackboard stored delete audit agent-memory browser" },
        ],
      }),
      T("Stats", "#/agents/stats", "How often each agent runs, and how good its answers are.", "stats metrics quality", { ai: true, admin: true, advanced: true }),
      T("Events", "#/agents/events", "The event feed the agents' rules router saw.", "rules router feed events", { ai: true, admin: true, advanced: true }),
    ],
  },
];

// Header actions (not top-level sections): the bell's two entries.
export const BELL = [
  { label: "Needs you", href: "#/alerts", desc: "Everything waiting on you: alerts that need action, approvals, votes and mentions.", kw: "alerts needs attention approvals votes mentions" },
  { label: "Notifications", href: "#/inbox", desc: "Votes, results of your pitches, fund trades, your price alerts and mentions.", kw: "inbox notifications mentions" },
];

// Account menu. `group: "admin"` items sit under an Admin subgroup (admins only).
export const ACCOUNT_ITEMS = [
  { label: "Profile", href: "#/members/me", icon: "user", desc: "Your public profile.", kw: "profile me" },
  { label: "Settings", href: "#/settings", icon: "gear", desc: "Fund policy, members and data settings.", kw: "policy members", more: true },
  { label: "Account", href: "#/account", icon: "sliders", desc: "Your password, preferences and notification choices.", kw: "account preferences password" },
  { label: "Start here", href: "#/learn", icon: "flag", desc: "A short guide to what PIF is and how to use it.", kw: "learn guide help onboarding", more: true },
  { label: "Glossary", href: "#/glossary", icon: "help", desc: "Plain-English definitions of the terms used in the app.", kw: "definitions terms jargon", more: true, guest: true },
  { label: "AI spending", href: "#/ai-spend", icon: "percent", desc: "AI budget and what it was spent on.", kw: "budget cost cap", group: "admin" },
  { label: "Data health", href: "#/data-health", icon: "check-circle", desc: "Which data sources are fresh, stale or failing.", kw: "collectors sources warehouse status", group: "admin" },
  { label: "Name matches", href: "#/name-matches", icon: "at", desc: "Company names the matcher is unsure about (admins only).", kw: "security master ticker alias review queue", group: "admin", advanced: true },
];

// Pages that are palette-only (they exist but have no nav slot of their own).
export const PALETTE_EXTRAS = [
  { label: "Open feed", href: "#/feed", kw: "team feed activity", ai: true },
  { label: "Shared memory", href: "#/memory", kw: "dossier notes remembered memory browser blackboard", ai: true },
];

// Old or renamed hashes. First segment (or "first/second" pair) -> new hash. Applied by the router
// before matching, so bookmarks and links in notes keep working.
export const REDIRECTS = {
  briefing: "#/today",
  discovery: "#/screener",
  ideas: "#/screen",
  signals: "#/insiders",
  "smart-money": "#/insiders",
  labs: "#/index-radar",
  portfolio: "#/",
  home: "#/",
  "agent-memory": "#/memory",
  "agents/memory": "#/memory",
};

// ---- helpers ----

const first = (hash) => String(hash).replace(/^#\/?/, "").split("?")[0].split("/")[0];

// [href, label, group, desc, also, segments] rows for subTabs()/tabNav in a section's views.
// `viewer` ({ai, admin, member}) drops tabs the viewer can't use; omit it for everything.
export const ADVANCED = "Advanced";
export function tabsFor(sectionKey, viewer = null) {
  const s = SECTIONS.find((x) => x.key === sectionKey);
  if (!s) return [];
  const rows = s.tabs
    .filter((t) => !viewer || ((!t.ai || viewer.ai) && (!t.admin || viewer.admin)))
    .map((t) => [t.href, t.label, t.advanced ? ADVANCED : undefined, t.desc, [...(t.also || []), ...(t.segments || []).map((g) => g.href)], t.segments]);
  return [...rows.filter((r) => !r[2]), ...rows.filter((r) => r[2])];   // Advanced tabs last, in their own group
}

export const sectionByKey = (key) => SECTIONS.find((s) => s.key === key);

// Every hash the manifest points at (tabs, segments, also, bell, account, extras, section landings, redirect targets).
export function allHashes() {
  const out = new Set();
  for (const s of SECTIONS) {
    out.add(s.href);
    for (const t of s.tabs) {
      out.add(t.href);
      for (const g of t.segments || []) out.add(g.href);
      for (const a of t.also || []) out.add(a);
    }
  }
  for (const b of BELL) out.add(b.href);
  for (const a of ACCOUNT_ITEMS) out.add(a.href);
  for (const e of PALETTE_EXTRAS) out.add(e.href);
  for (const r of Object.values(REDIRECTS)) out.add(r);
  return [...out];
}

// First path segment -> section key, for highlighting the nav (includes redirected-from and tab hashes).
export function sectionMap() {
  const m = {};
  for (const s of SECTIONS) {
    const add = (h) => { m[first(h)] = s.key; };
    s.tabs.forEach((t) => { add(t.href); (t.also || []).forEach(add); (t.segments || []).forEach((g) => add(g.href)); });
  }
  return m;
}

// Palette pages generated from the manifest: [name, href, keywords, gate] with gate "ai" | "admin" | "".
export function paletteEntries() {
  const out = [];
  const seen = new Set();
  const add = (name, href, kw, gate = "") => { if (!seen.has(href)) { seen.add(href); out.push([name, href, kw || "", gate]); } };
  for (const s of SECTIONS) {
    const pre = s.key === "today" ? "" : `${s.label}: `;
    for (const t of s.tabs) {
      add(`${pre}${t.label}`, t.href, `${t.kw} ${t.desc}`, t.ai || s.ai ? "ai" : "");
      for (const g of (t.segments || []).slice(1)) add(`${pre}${g.label}`, g.href, `${g.kw || ""} ${g.desc || ""}`, t.ai || s.ai ? "ai" : "");
    }
  }
  for (const b of BELL) add(b.label, b.href, b.kw);
  for (const a of ACCOUNT_ITEMS) add(a.group === "admin" ? `${a.label} (admins)` : a.label, a.href, `${a.kw} ${a.desc}`, a.group === "admin" ? "admin" : "");
  for (const e of PALETTE_EXTRAS) add(e.label, e.href, e.kw, e.ai ? "ai" : "");
  return out;
}

// The phone "More" sheet: everything that isn't in the bottom bar.
export function moreItems() {
  const items = [];
  for (const s of SECTIONS) if (!BAR_KEYS.includes(s.key)) items.push({ label: s.label, href: s.href, ai: !!s.ai, icon: s.icon, section: s.key });
  for (const s of SECTIONS) if (BAR_KEYS.includes(s.key)) for (const t of s.tabs) if (t.more) items.push({ label: t.label, href: t.href, ai: !!t.ai, icon: t.label === "Notes" ? "doc" : "target" });
  for (const a of ACCOUNT_ITEMS) if (a.more) items.push({ label: a.label, href: a.href, icon: a.icon });
  return items;
}
export const BAR_KEYS = ["today", "portfolio", "research", "ideas"];

// Does `pattern` ("research/:symbol") match the segments of `hash`? Optional segments end in "?".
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
export function matchesPattern(pattern, segments) {
  const parts = pattern.split("/").filter(Boolean);
  return parts.length === segments.length && parts.every((p, i) => p.startsWith(":") || p === segments[i]);
}
export function hashSegments(hash) {
  return String(hash).replace(/^#/, "").split("?")[0].split("/").filter(Boolean);
}

// Where an old hash goes, or null.
export function redirectFor(hash) {
  const seg = hashSegments(hash);
  const to = seg.length === 1 || seg.length === 2 ? REDIRECTS[seg.join("/")] : null;
  return to || null;
}

// ---- rendering (DOM-free: returns HTML strings) ----

const escAttr = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const svg = (name, size = 16, cls = "icon nav-icon") => `<svg class="${cls}" width="${size}" height="${size}" aria-hidden="true" focusable="false"><use href="/icons.svg#i-${name}"/></svg>`;

// The primary nav: one link per section, plus a phone-only More button.
export function primaryNavHtml() {
  const links = SECTIONS.map((s) => {
    const phoneMore = !BAR_KEYS.includes(s.key);
    return `<a class="nav-link${s.ai ? " hidden" : ""}"${s.ai ? ` id="${s.key}Nav" data-requires="ai"` : ""} href="${s.href}" data-section="${s.key}"${phoneMore ? ' data-phone="more"' : ""} title="${escAttr(s.tabs[0].desc)}">${svg(s.icon)}${escAttr(s.label)}</a>`;
  }).join("");
  const more = `<button type="button" class="nav-link nav-more" id="navMore" aria-haspopup="dialog" aria-expanded="false" data-section="more">${svg("more-horizontal")}More</button>`;
  // M1: a centre "+" in the phone bottom bar opens the quick-add sheet (see app.js).
  const plus = `<button type="button" class="nav-link nav-quick" id="navQuick" aria-haspopup="dialog" aria-expanded="false" aria-label="Quick add" data-section="quick">${svg("plus", 20)}<span class="sr-only">Quick add</span></button>`;
  const parts = links.split("</a>");
  const at = 2; // after Today and Portfolio
  const head = parts.slice(0, at).join("</a>") + "</a>";
  const tail = parts.slice(at).join("</a>");
  return head + plus + tail + more;
}

// Quick-add sheet rows: record trade (traders), add ticker to a list, note, Ask PIF (AI members).
export function quickAddItems({ trader = false, ai = false, member = false } = {}) {
  if (!member) return [];
  return [
    trader ? { key: "trade", label: "Record a trade", href: "#/transactions" } : null,
    { key: "list", label: "Add a ticker to a list" },
    { key: "note", label: "Write a note" },
    ai ? { key: "ask", label: "Ask PIF", href: "#/agents/ask" } : null,
  ].filter(Boolean);
}

export function moreSheetHtml({ ai = false } = {}) {
  const link = (i) => `<a class="account-item" href="${i.href}">${svg(i.icon, 18, "icon")}<span>${escAttr(i.label)}</span></a>`;
  return `<div class="account-menu-body" data-more-menu>${moreItems().filter((i) => ai || !i.ai).map(link).join("")}</div>`;
}

// Segmented header + description line that goes under a section's tab strip (used by subTabs).
export function activeTabOf(items, activeHref) {
  return items.find((it) => it[0] === activeHref) || items.find((it) => (it[4] || []).includes(activeHref)) || null;
}
