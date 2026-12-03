// Finviz-backed stock screener (Phase 2). Server: routes/dataScreen.js.
export default { pattern: "screen", load: () => import("../views/screen.js"), section: "ideas" };
