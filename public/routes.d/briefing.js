// Daily Pitzer briefing. Server: routes/dataScreen.js (/api/fund/briefing).
export default { pattern: "briefing", load: () => import("../views/briefing.js"), section: "today" };
