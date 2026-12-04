// Saved screener views (Phase 2b-4): a name plus the filters, shared with the whole club.
// Mirrors db/migrations/pg/0013_screen_views.sql. Idempotent.
module.exports = function apply(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS screen_views (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      filters TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
};
