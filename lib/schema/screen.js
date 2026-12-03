// Screener snapshot (Phase 2): the last Finviz screener rows we pulled, one row per symbol, overwritten on each pull.
// Mirrors db/migrations/pg/0008_screen_snapshot.sql (cache schema: vendor data, short retention). Idempotent.
module.exports = function apply(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS screen_snapshot (
      symbol TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      source TEXT NOT NULL,
      as_of TEXT NOT NULL,
      license TEXT NOT NULL DEFAULT 'internal' CHECK (license IN ('internal','redistributable'))
    );
  `);
};
