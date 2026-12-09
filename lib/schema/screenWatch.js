// E3 (screen history features): per-member "alert me" flags on saved screens, the last matched set of each saved
// screen with its enter/exit events, and per-member field-change alert rules. Additive. Mirrors
// db/migrations/pg/0017_screen_watch.sql. Idempotent.
module.exports = function apply(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS screen_watch (
      view_id INTEGER NOT NULL REFERENCES screen_views(id) ON DELETE CASCADE,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (view_id, member_id)
    );
    CREATE TABLE IF NOT EXISTS screen_view_state (
      view_id INTEGER PRIMARY KEY REFERENCES screen_views(id) ON DELETE CASCADE,
      baselined_day TEXT NOT NULL,
      last_day TEXT NOT NULL,
      matched INTEGER NOT NULL DEFAULT 0,
      skipped TEXT
    );
    CREATE TABLE IF NOT EXISTS screen_view_members (
      view_id INTEGER NOT NULL REFERENCES screen_views(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      since_day TEXT NOT NULL,
      PRIMARY KEY (view_id, symbol)
    );
    CREATE TABLE IF NOT EXISTS screen_view_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      view_id INTEGER NOT NULL REFERENCES screen_views(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      kind TEXT NOT NULL,
      day TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS screen_view_events_by_view ON screen_view_events (view_id, day);
    CREATE TABLE IF NOT EXISTS field_alert_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      field TEXT NOT NULL,
      op TEXT NOT NULL,
      value REAL NOT NULL,
      window_days INTEGER NOT NULL DEFAULT 7,
      active INTEGER NOT NULL DEFAULT 1,
      last_state INTEGER,
      last_value REAL,
      last_fired_at TEXT,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS field_alert_rules_by_member ON field_alert_rules (member_id);
  `);
};
