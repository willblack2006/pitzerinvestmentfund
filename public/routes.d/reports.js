// E1 Reporting: fund report, review pack, position one-pager. Section: holdings (under Holdings > Reports).
const load = (kind) => () => import("../views/reports.js").then((m) => ({ ...m, mount: (c, p) => m.mount(c, { ...p, kind }) }));
export default [
  { pattern: "reports", load: load("fund"), section: "portfolio" },
  { pattern: "reports/pack", load: load("pack"), section: "portfolio" },
  { pattern: "reports/position/:symbol", load: load("position"), section: "portfolio" },
];
