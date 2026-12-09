// Target weights (E2, FD-1): one row per holding (or "Cash") with its target share of NAV including
// cash, in percent. Additive. Mirrors db/migrations/pg/0016_target_weights.sql. Idempotent.
module.exports = function apply(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS target_weights (
      symbol TEXT PRIMARY KEY,
      target_pct REAL NOT NULL,
      updated_by TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
};
