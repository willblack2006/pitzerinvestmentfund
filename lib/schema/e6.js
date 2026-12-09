// E6 (next tier): Fama-French factor returns cached by the collector (FD-3) and per-member learning path
// progress (FD-27). Additive, idempotent. Mirrors db/migrations/pg/0020_e6_next_tier.sql. Snake_case columns.
module.exports = function apply(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS factor_returns (
      day TEXT NOT NULL,
      series TEXT NOT NULL,
      mkt_rf REAL,
      smb REAL,
      hml REAL,
      rf REAL,
      mom REAL,
      source TEXT NOT NULL DEFAULT '',
      as_of TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (day, series)
    );
    CREATE TABLE IF NOT EXISTS learn_path_progress (
      member_id INTEGER NOT NULL,
      path_id TEXT NOT NULL,
      lesson_id TEXT NOT NULL,
      completed_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (member_id, path_id, lesson_id)
    );
  `);
};
