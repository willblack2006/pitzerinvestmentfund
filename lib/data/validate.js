// Nightly validation of the stored public data (Phase 3). Each check is one query that counts bad rows, written
// to run unchanged on SQLite and Postgres. A check with `warn: true` is reported but does not fail the run.
// Results are stored in data_check_runs and shown on the Data health page.
const adb = require("../db");
const { sqlNow } = require("../db/time");

const DAY = 24 * 60 * 60 * 1000;
const DATE_BAD = "NOT LIKE '____-__-__'"; // anything that is not YYYY-MM-DD shaped

// bad(params) -> SQL returning one row { n } = number of offending rows.
const CHECKS = [
  { name: "events: filed_date is YYYY-MM-DD", sql: `SELECT COUNT(*) AS n FROM alt_events WHERE filed_date ${DATE_BAD}` },
  { name: "events: not filed in the future", params: () => [new Date(Date.now() + DAY).toISOString().slice(0, 10)], sql: "SELECT COUNT(*) AS n FROM alt_events WHERE filed_date > ?" },
  { name: "events: every row has a source, id and as_of", sql: "SELECT COUNT(*) AS n FROM alt_events WHERE source IS NULL OR source = '' OR source_id IS NULL OR source_id = '' OR as_of IS NULL OR as_of = ''" },
  { name: "events: license is internal or redistributable", sql: "SELECT COUNT(*) AS n FROM alt_events WHERE license IS NULL OR license NOT IN ('internal','redistributable')" },
  { name: "events: congress trades are never redistributable", sql: "SELECT COUNT(*) AS n FROM alt_events WHERE source = 'congress_ptr' AND license <> 'internal'" },
  { name: "series: dates are YYYY-MM-DD", sql: `SELECT COUNT(*) AS n FROM alt_series WHERE date ${DATE_BAD}` },
  { name: "series: no empty source, entity or metric", sql: "SELECT COUNT(*) AS n FROM alt_series WHERE source = '' OR entity = '' OR metric = ''" },
  { name: "securities: ticker is upper case with a name", sql: "SELECT COUNT(*) AS n FROM securities WHERE ticker <> upper(ticker) OR name IS NULL OR name = ''" },
  { name: "securities: ETF flag is 0 or 1", sql: "SELECT COUNT(*) AS n FROM securities WHERE is_etf NOT IN (0, 1)" },
  { name: "13F positions: shares and value are not negative", sql: "SELECT COUNT(*) AS n FROM thirteenf_positions WHERE shares < 0 OR value < 0" },
  { name: "screener snapshot: license is valid", sql: "SELECT COUNT(*) AS n FROM screen_snapshot WHERE license NOT IN ('internal','redistributable')" },
  {
    name: "database: under 70% of its storage", warn: true,
    skipIf: async () => adb.driver !== "postgres",
    fn: async () => ((await require("./dbSize").dbSize()).warn ? 1 : 0),
  },
  {
    // Restores the newest export into temporary tables and compares counts (lib/backupPg.js); a missing or stale one warns.
    name: "backup: newest Postgres export restores and is under 36 hours old", warn: true,
    skipIf: async () => adb.driver !== "postgres",
    fn: async () => { const v = await require("../backupPg").verify(); return v.problems.length + (v.ageHours > 36 ? 1 : 0); },
  },
  {
    name: "screener snapshot: refreshed in the last 3 days", warn: true, params: () => [new Date(Date.now() - 3 * DAY).toISOString()],
    skipIf: async () => !(await adb.one("SELECT 1 AS x FROM screen_snapshot LIMIT 1")),
    sql: "SELECT CASE WHEN MAX(as_of) < ? THEN 1 ELSE 0 END AS n FROM screen_snapshot",
  },
];

async function runChecks() {
  const results = [];
  for (const c of CHECKS) {
    try {
      if (c.skipIf && (await c.skipIf())) { results.push({ name: c.name, status: "skipped", bad: 0 }); continue; }
      const n = c.fn ? Number(await c.fn()) : Number((await adb.one(c.sql, c.params ? c.params() : []))?.n || 0);
      results.push({ name: c.name, status: n === 0 ? "ok" : c.warn ? "warn" : "fail", bad: n });
    } catch (err) {
      // SQLite creates some warehouse tables on first use; a table that isn't there yet has nothing to check.
      if (/no such table|does not exist/i.test(String(err.message))) { results.push({ name: c.name, status: "skipped", bad: 0 }); continue; }
      results.push({ name: c.name, status: "error", bad: 0, error: String(err.message || err).slice(0, 200) });
    }
  }
  return results;
}

// Runs every check and stores the result. Returns { id, ok, failures, results }.
async function validate() {
  const results = await runChecks();
  const failures = results.filter((r) => r.status === "fail" || r.status === "error").length;
  const ok = failures === 0 ? 1 : 0;
  const row = await adb.one("INSERT INTO data_check_runs (ran_at, ok, failures, results) VALUES (?, ?, ?, ?) RETURNING id", [sqlNow(), ok, failures, JSON.stringify(results)]);
  // keep the last 60 runs
  await adb.run("DELETE FROM data_check_runs WHERE id <= ?", [row.id - 60]);
  return { id: row.id, ok: !!ok, failures, results };
}

async function latest() {
  const r = await adb.one("SELECT id, ran_at, ok, failures, results FROM data_check_runs ORDER BY id DESC LIMIT 1");
  return r ? { id: r.id, ranAt: r.ran_at, ok: !!r.ok, failures: r.failures, results: JSON.parse(r.results) } : null;
}

// Once a day, a little after the collectors have had time to run.
function schedule() {
  if (process.env.COLLECTORS === "off") return;
  require("../platform/jobs").register("data:validate", { everyMs: DAY, delayMs: 30 * 60 * 1000, fn: () => validate() });
}

module.exports = { CHECKS, runChecks, validate, latest, schedule };
