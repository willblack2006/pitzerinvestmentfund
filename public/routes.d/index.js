// Route registry (agent platform, plan 3.6). Each workstream adds one file next to this one:
//
//   // public/routes.d/feed.js
//   export default { pattern: "feed/:tab?", load: () => import("../views/feed.js"), section: "agents" };
//
// and appends its file name to ROUTE_FILES below (append-only, one line each). A trailing "?"
// makes a segment optional. `section` is the top nav item to highlight. A file that fails to
// load is skipped with a console warning, so one broken route can't take down the app.
// A file may also export an array of entries.
export const ROUTE_FILES = [
  "signalMatrix.js", // WS10
  "compare.js", // WS10
  "theses.js",
  "cockpit.js",
  "teams.js",
  "observability.js",
  "memory.js",
  "agentBuilder.js",
  "feed.js",
  "dataHealth.js", // public-data rebuild 1.1
  "nameMatches.js", // public-data rebuild 1.3
  "screen.js", // Phase 2 screener
  "market.js", // Phase 2 market overview
  "whyCheap.js", // screener plan: value-trap check
  "reports.js", // E1 reporting
  "rebalance.js", // E2: portfolio management
  "screenWatch.js", // E3: screen history features
  "meetings.js", // E4: meetings, pipeline, coverage, journal
  "earnings.js", // E5: earnings week, review queue
  "e6.js", // E6: convergence, KPI drift, Fama-French, memory browser, data trust
];
