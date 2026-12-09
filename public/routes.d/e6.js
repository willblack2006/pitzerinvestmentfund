// E6 next tier. Pages live under existing sections (no new top-level nav item); each is a segment in public/nav.js.
// Patterns are literal strings (test/nav.test.js reads them from the source).
const page = (kind) => () => import("../views/e6.js").then((m) => ({ ...m, mount: (c, p) => m.mount(c, { ...p, kind }), title: m.titles[kind] }));
export default [
  { pattern: "convergence", load: page("convergence"), section: "market" },
  { pattern: "thesis-drift", load: page("thesis-drift"), section: "research" },
  { pattern: "fama-french", load: page("fama-french"), section: "portfolio" },
  { pattern: "agent-memory", load: page("agent-memory"), section: "agents" },
  { pattern: "data-trust", load: page("data-trust"), section: "portfolio" },
];
