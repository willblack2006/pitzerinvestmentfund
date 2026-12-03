// Market-data warehouse (public-data rebuild plan, step 1.1): a second SQLite file attached to the
// main database as schema "wh". Heavy, rebuildable data (collected series, later XBRL facts,
// Finviz history, events) lives here so it can be deleted and rebuilt from its sources without
// touching member data in pif.db. Backups (lib/backup.js) cover pif.db only, on purpose.
//
//   WAREHOUSE_PATH  defaults to warehouse.db next to pif.db (on Render: /data/warehouse.db)
//
// Queries go through the main connection and name tables unqualified (`FROM alt_series`): SQLite
// resolves them through the attached wh schema, Postgres through its search_path (facts, app).
// On Postgres there is no attach: db/migrations/pg own the schema (facts.alt_series, app.collector_runs, ...).
const path = require("path");
const adb = require("./db");

const whPath = process.env.WAREHOUSE_PATH || path.join(path.dirname(process.env.DB_PATH || path.join(__dirname, "..", "data", "pif.db")), "warehouse.db");

let attached = null;
// Attaches the warehouse file and creates its tables (SQLite only; a no-op on Postgres).
function attach() {
  if (adb.driver === "postgres") return Promise.resolve(null);
  if (!attached) {
    attached = (async () => {
      const already = (await adb.many("PRAGMA database_list")).some((r) => r.name === "wh");
      if (!already) await adb.run("ATTACH DATABASE ? AS wh", [whPath]);
      await adb.exec("PRAGMA wh.journal_mode = WAL");
      await adb.exec(`
        -- One row per collector run, so a missing day reads as missing rather than as zero.
        CREATE TABLE IF NOT EXISTS wh.collector_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          collector TEXT NOT NULL,
          started_at TEXT NOT NULL,
          finished_at TEXT,
          status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','ok','empty','error')),
          rows INTEGER NOT NULL DEFAULT 0,
          as_of TEXT,            -- the data date the run covered (e.g. the trading day of a file)
          message TEXT,
          trigger TEXT NOT NULL DEFAULT 'schedule'
        );
        CREATE INDEX IF NOT EXISTS wh.collector_runs_by_name ON collector_runs(collector, started_at);

        -- Numeric time series keyed by (source, entity, metric, date): short volume, ETF weights,
        -- estimate snapshots and the like. entity is usually a ticker.
        CREATE TABLE IF NOT EXISTS wh.alt_series (
          source TEXT NOT NULL,
          entity TEXT NOT NULL,
          metric TEXT NOT NULL,
          date TEXT NOT NULL,
          value REAL,
          PRIMARY KEY (source, entity, metric, date)
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS wh.alt_series_by_date ON alt_series(source, metric, date);
      `);
    })().catch((err) => { attached = null; throw err; });
  }
  return attached.then(() => null);
}

// Size of the warehouse file in bytes (0 if it doesn't exist yet, and on Postgres).
function sizeBytes() {
  try { return require("fs").statSync(whPath).size; } catch { return 0; }
}

// Upserts many alt_series rows in one transaction. rows: [{ source, entity, metric, date, value }]
async function putSeries(rows) {
  await attach();
  await adb.tx(async (t) => {
    for (const r of rows) {
      await t.run(`INSERT INTO alt_series (source, entity, metric, date, value) VALUES (@source, @entity, @metric, @date, @value)
        ON CONFLICT (source, entity, metric, date) DO UPDATE SET value = excluded.value`, r);
    }
  });
  return rows.length;
}

// One entity's series, oldest first.
async function getSeries({ source, entity, metric, since = "0000-00-00", limit = 5000 }) {
  await attach();
  return adb.many(`SELECT date, value FROM alt_series WHERE source = ? AND entity = ? AND metric = ? AND date >= ? ORDER BY date LIMIT ?`,
    [source, entity, metric, since, limit]);
}

module.exports = { attach, putSeries, getSeries, sizeBytes, path: whPath };
