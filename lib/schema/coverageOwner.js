// Coverage owner and "mark reviewed" per holding (wave 3A). One row per ticker: who owns the name, and the last
// time anyone marked it reviewed (with who). Additive, idempotent. Mirrors db/migrations/pg/0040_coverage_owner.sql.
module.exports = function apply(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS coverage_owner (
      symbol TEXT PRIMARY KEY,
      owner_id INTEGER,
      owner_name TEXT NOT NULL DEFAULT '',
      assigned_by TEXT NOT NULL DEFAULT '',
      assigned_at TEXT,
      last_reviewed_at TEXT,
      reviewed_by_id INTEGER,
      reviewed_by TEXT NOT NULL DEFAULT ''
    );
  `);
};
