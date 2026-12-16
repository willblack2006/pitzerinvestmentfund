// Replay protection for ledger writes: a repeat POST with the same Idempotency-Key and member gets the stored
// status and body back instead of writing again. Rows older than 24h are pruned on write. Mirrors
// db/migrations/pg/0025_idempotency_keys.sql. Idempotent.
module.exports = function apply(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS idempotency_keys (
      idem_key TEXT NOT NULL,
      member_id INTEGER NOT NULL,
      route TEXT NOT NULL DEFAULT '',
      status INTEGER NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (member_id, idem_key)
    );
    CREATE INDEX IF NOT EXISTS idempotency_keys_created ON idempotency_keys (created_at);
  `);
};
