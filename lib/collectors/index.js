// Collector framework (public-data rebuild plan, step 1.1). A collector is a module that pulls
// one public source on a schedule and stores what it got in the warehouse (lib/warehouse.js).
// Each one is defined here with define(), runs as a background job (lib/platform/jobs.js, so
// rounds never overlap), and logs every run to collector_runs (wh.collector_runs on SQLite, app.collector_runs on Postgres). The Data health page
// (#/data-health) reads status() to show when each source last worked.
//
//   define({
//     name: "finra-short-volume", label: "FINRA short volume", source: "FINRA Reg SHO daily files",
//     sourceUrl: "https://...", everyMs: 6 * HOUR, staleAfterMs: 4 * DAY,
//     collect: async ({ trigger }) => ({ rows: 123, asOf: "2026-11-25", message: "optional note" }),
//   })
//
// collect() returning rows: 0 is logged as "empty" (nothing new is normal for many sources);
// throwing is logged as "error" with the message. Set COLLECTORS=off to skip scheduling them
// (they can still be run by hand from the Data health page).
const adb = require("../db");
const warehouse = require("../warehouse");
const jobs = require("../platform/jobs");

const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const defs = new Map();

function define(def) {
  const { name, collect, everyMs } = def;
  if (!name || typeof collect !== "function" || !(everyMs > 0)) throw new Error("collector needs name, collect() and everyMs");
  const full = { label: name, source: "", sourceUrl: null, delayMs: 2 * MIN, staleAfterMs: everyMs * 3, ...def };
  defs.set(name, full);
  if (process.env.COLLECTORS !== "off") {
    jobs.register(`collector:${name}`, { everyMs: full.everyMs, delayMs: full.delayMs, fn: () => run(name, "schedule") });
  }
  return full;
}

// Runs one collector now and logs it. Returns the finished run row. Never throws for a
// collector failure (that's recorded); throws only for an unknown name.
async function run(name, trigger = "manual") {
  const def = defs.get(name);
  if (!def) throw Object.assign(new Error(`No collector named ${name}`), { status: 404 });
  await warehouse.attach();
  const startedAt = new Date().toISOString();
  const { id } = await adb.one("INSERT INTO collector_runs (collector, started_at, trigger) VALUES (?, ?, ?) RETURNING id", [name, startedAt, trigger]);
  let status = "ok", rows = 0, asOf = null, message = null;
  try {
    const r = (await def.collect({ trigger, lastOk: await lastOk(name) })) || {};
    rows = Number(r.rows) || 0;
    asOf = r.asOf || null;
    message = r.message ? String(r.message).slice(0, 500) : null;
    if (!rows) status = "empty";
  } catch (err) {
    status = "error";
    message = String(err?.message || err).slice(0, 500);
    console.error(`[collector] ${name} failed:`, message);
  }
  await adb.run("UPDATE collector_runs SET finished_at = ?, status = ?, rows = ?, as_of = ?, message = ? WHERE id = ?",
    [new Date().toISOString(), status, rows, asOf, message, id]);
  return adb.one("SELECT * FROM collector_runs WHERE id = ?", [id]);
}

// Most recent successful run (status ok) of a collector, or null.
async function lastOk(name) {
  await warehouse.attach();
  return (await adb.one("SELECT * FROM collector_runs WHERE collector = ? AND status = 'ok' ORDER BY id DESC LIMIT 1", [name])) || null;
}

// A run still marked "running" from before a restart never finished; close it as an error.
async function closeAbandoned() {
  await warehouse.attach();
  return (await adb.run("UPDATE collector_runs SET status = 'error', finished_at = started_at, message = 'Server restarted during this run' WHERE status = 'running'")).changes;
}

// Everything the Data health page shows.
async function status({ now = Date.now(), recent = 40 } = {}) {
  await warehouse.attach();
  const since = new Date(now - 7 * DAY).toISOString();
  const jobState = new Map(jobs.status().map((j) => [j.name, j]));
  const collectors = [];
  for (const d of defs.values()) {
    const l = (await adb.one("SELECT * FROM collector_runs WHERE collector = ? ORDER BY id DESC LIMIT 1", [d.name])) || null;
    const g = (await adb.one("SELECT * FROM collector_runs WHERE collector = ? AND status IN ('ok','empty') ORDER BY id DESC LIMIT 1", [d.name])) || null;
    const weekRows = await adb.many("SELECT status, COUNT(*) AS n, SUM(rows) AS rows FROM collector_runs WHERE collector = ? AND started_at >= ? GROUP BY status", [d.name, since]);
    const counts = Object.fromEntries(weekRows.map((r) => [r.status, { runs: r.n, rows: r.rows || 0 }]));
    let failStreak = 0;
    for (const r of await adb.many("SELECT status FROM collector_runs WHERE collector = ? AND status != 'running' ORDER BY id DESC LIMIT 20", [d.name])) { if (r.status !== "error") break; failStreak++; }
    const goodAt = g ? Date.parse(g.finished_at || g.started_at) : null;
    const health = !l ? "never" : failStreak >= 3 ? "failing" : goodAt == null || now - goodAt > d.staleAfterMs ? "stale" : failStreak ? "flaky" : "ok";
    collectors.push({
      name: d.name, label: d.label, source: d.source, sourceUrl: d.sourceUrl, everyMs: d.everyMs, staleAfterMs: d.staleAfterMs,
      health, failStreak, last: l, lastGood: g, week: counts, running: !!jobState.get(`collector:${d.name}`)?.running,
    });
  }
  const runs = await adb.many("SELECT * FROM collector_runs ORDER BY id DESC LIMIT ?", [recent]);
  const seriesRows = (await adb.one("SELECT COUNT(*) AS n FROM alt_series")).n;
  return { collectors, runs, warehouse: { path: warehouse.path, bytes: warehouse.sizeBytes(), seriesRows }, scheduled: process.env.COLLECTORS !== "off" };
}

// Collector health alerts: tell the admins once when a collector flips to "failing" or "stale", not on every check.
// Recovering (back to ok/flaky) re-arms it. The last state is kept in memory, so a restart may repeat one alert.
const lastHealth = new Map();
async function checkHealth({ now = Date.now() } = {}) {
  const { collectors } = await status({ now });
  const flipped = [];
  for (const c of collectors) {
    const prev = lastHealth.get(c.name);
    lastHealth.set(c.name, c.health);
    if ((c.health === "failing" || c.health === "stale") && prev !== c.health) flipped.push(c);
  }
  if (flipped.length) {
    await require("../adminAlert").notifyAdmins({
      title: flipped.length === 1 ? `Collector ${flipped[0].label || flipped[0].name} is ${flipped[0].health}` : `${flipped.length} collectors are failing or stale`,
      body: flipped.map((c) => `${c.label || c.name}: ${c.health}${c.last?.message ? ` (${String(c.last.message).slice(0, 100)})` : ""}`).join("; ") + ".",
      link: "#/data-health",
    });
  }
  return flipped.map((c) => ({ name: c.name, health: c.health }));
}

function schedule() {
  if (process.env.COLLECTORS === "off") return;
  jobs.register("collectors:health", { everyMs: 30 * MIN, delayMs: 10 * MIN, fn: () => checkHealth() });
}

function list() { return [...defs.values()]; }

// Loading the collector modules defines them. Add new collectors to this list.
function loadAll() {
  require("./finraShortVolume");
  require("./yahooEstimates");
  require("./securityMaster");
  require("./secFilings");
  require("./form4");
  require("./congress");
  require("./lobbying");
  require("./contracts");
  require("./finraOtc");
  require("./secFtd");
  require("./frenchFactors");
}

module.exports = { define, run, lastOk, status, checkHealth, schedule, _lastHealth: lastHealth, list, loadAll, closeAbandoned, MIN, HOUR, DAY, _defs: defs };
