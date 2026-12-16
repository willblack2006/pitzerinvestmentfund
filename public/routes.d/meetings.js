// E4: meetings and minutes, idea pipeline, coverage matrix, decision journal. Section: ideas (under Ideas > Pitches).
// The route params carry no `kind`, so the page title is set here (it used to read "Meetings" on every page).
const TITLES = { meetings: "Meetings", pipeline: "Idea pipeline", coverage: "Coverage", journal: "Decision journal" };
const load = (kind) => () => import("../views/meetings.js").then((m) => ({ ...m, title: TITLES[kind], mount: (c, p) => m.mount(c, { ...p, kind }) }));
export default [
  { pattern: "meetings/:id?", load: load("meetings"), section: "ideas" },
  { pattern: "pipeline", load: load("pipeline"), section: "ideas" },
  { pattern: "coverage", load: load("coverage"), section: "ideas" },
  { pattern: "journal", load: load("journal"), section: "ideas" },
];
