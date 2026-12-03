// Nightly data validation results (Phase 3): one row per run with the per-check results as JSON.
// Mirrors db/migrations/pg/0009_data_checks.sql. Idempotent.
module.exports = function apply(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS data_check_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ran_at TEXT NOT NULL,
      ok INTEGER NOT NULL,
      failures INTEGER NOT NULL,
      results TEXT NOT NULL
    );
  `);
};
