// Portfolio management (E2): targets and rebalance, what-if, liquidity, cash/dividend/drift calendar.
// Server: routes/rebalance.js.
export default { pattern: "rebalance/:panel?", load: () => import("../views/rebalance.js"), section: "portfolio" };
