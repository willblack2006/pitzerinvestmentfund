// Name matches review queue (public-data rebuild, step 1.3).
export default { pattern: "name-matches/:tab?", load: () => import("../views/nameMatches.js"), section: "settings" };
