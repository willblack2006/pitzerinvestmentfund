// E4 (meetings and coverage): meetings + agenda items + action items (FD-24), idea stages and their log
// (FD-11), coverage assignments (FD-12), pitch rubric scores (FD-25), decision journal (FD-26).
// Additive, idempotent. Mirrors db/migrations/pg/0018_meetings_coverage.sql. Snake_case columns.
module.exports = function apply(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meetings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL DEFAULT '',
      meeting_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'planned',
      notes TEXT NOT NULL DEFAULT '',
      agenda_notes TEXT NOT NULL DEFAULT '[]',
      created_by_id INTEGER,
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS meeting_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      kind TEXT NOT NULL DEFAULT 'custom',
      ref_key TEXT NOT NULL DEFAULT '',
      pitch_id INTEGER,
      symbol TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      minutes TEXT NOT NULL DEFAULT '',
      decision TEXT NOT NULL DEFAULT '',
      vote_yes INTEGER,
      vote_no INTEGER,
      vote_abstain INTEGER,
      UNIQUE (meeting_id, ref_key)
    );
    CREATE TABLE IF NOT EXISTS meeting_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      item_id INTEGER,
      text TEXT NOT NULL,
      assignee_id INTEGER,
      assignee_name TEXT NOT NULL DEFAULT '',
      due_date TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      done_at TEXT
    );
    CREATE TABLE IF NOT EXISTS idea_stages (
      symbol TEXT PRIMARY KEY,
      stage TEXT NOT NULL,
      manual INTEGER NOT NULL DEFAULT 0,
      updated_by TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS idea_stage_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      from_stage TEXT NOT NULL DEFAULT '',
      to_stage TEXT NOT NULL,
      moved_by TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS coverage (
      symbol TEXT NOT NULL,
      member_id INTEGER NOT NULL,
      member_name TEXT NOT NULL DEFAULT '',
      last_reviewed_at TEXT,
      assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (symbol, member_id)
    );
    CREATE TABLE IF NOT EXISTS pitch_rubric (
      pitch_id INTEGER NOT NULL,
      member_id INTEGER NOT NULL,
      thesis INTEGER NOT NULL,
      valuation INTEGER NOT NULL,
      risks INTEGER NOT NULL,
      catalysts INTEGER NOT NULL,
      sizing INTEGER NOT NULL,
      comment TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (pitch_id, member_id)
    );
    CREATE TABLE IF NOT EXISTS decision_journal (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL DEFAULT 'trade',
      pitch_id INTEGER,
      transaction_id INTEGER,
      symbol TEXT NOT NULL,
      direction TEXT NOT NULL DEFAULT 'buy',
      decided_on TEXT NOT NULL,
      price_at_decision REAL,
      price_source TEXT NOT NULL DEFAULT '',
      expected_outcome TEXT NOT NULL DEFAULT '',
      expected_return_pct REAL,
      review_date TEXT NOT NULL,
      review_note TEXT NOT NULL DEFAULT '',
      member_id INTEGER,
      member_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
};
