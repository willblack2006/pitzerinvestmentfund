// Monthly bear-case batch (E5, FD-33): one row per holding per month with the model's bear case, plus one row per
// skipped month (symbol '') that records why nothing ran. Additive. Mirrors db/migrations/pg/0019_bear_cases.sql.
module.exports = function apply(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bear_cases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      month TEXT NOT NULL,
      symbol TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'done',
      reason TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '{}',
      run_id INTEGER,
      cost_usd REAL NOT NULL DEFAULT 0,
      dry_run INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS bear_cases_by_month ON bear_cases (month, symbol);
  `);
};
