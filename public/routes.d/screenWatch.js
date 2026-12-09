// Screen history features (E3): what changed, alerts, revision heatmap, backtest. Server: routes/screenWatch.js.
export default { pattern: "screen-watch/:panel?", load: () => import("../views/screenWatch.js"), section: "ideas" };
