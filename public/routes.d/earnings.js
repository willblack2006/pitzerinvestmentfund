// E5: earnings-week pack (Market > Macro & calendar) and holding review queue (Portfolio > Holdings).
export default [
  { pattern: "earnings-week", load: () => import("../views/earningsWeek.js"), section: "market" },
  { pattern: "review-queue", load: () => import("../views/reviewQueue.js"), section: "portfolio" },
];
