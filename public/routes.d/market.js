// Market overview from the screener universe (Phase 2). Server: routes/dataScreen.js (/api/data/market).
export default { pattern: "market", load: () => import("../views/market.js"), section: "market" };
