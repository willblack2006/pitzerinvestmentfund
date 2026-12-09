// E4: meetings and minutes, idea pipeline, coverage matrix, decision journal. Section: ideas (under Ideas > Pitches).
const load = (kind) => () => import("../views/meetings.js").then((m) => ({ ...m, mount: (c, p) => m.mount(c, { ...p, kind }) }));
export default [
  { pattern: "meetings/:id?", load: load("meetings"), section: "ideas" },
  { pattern: "pipeline", load: load("pipeline"), section: "ideas" },
  { pattern: "coverage", load: load("coverage"), section: "ideas" },
  { pattern: "journal", load: load("journal"), section: "ideas" },
];
