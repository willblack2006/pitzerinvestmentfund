// Per-feature model routes (Phase 4): which provider and model a feature uses, and whether it passed its eval.
// Mirrors db/migrations/pg/0010_llm_routes.sql. Idempotent.
module.exports = function apply(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS llm_routes (
      feature TEXT PRIMARY KEY,
      tier TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('promoted','rejected','demoted')),
      pass_rate REAL,
      cases INTEGER NOT NULL DEFAULT 0,
      eval_at TEXT NOT NULL,
      note TEXT
    );
  `);
};
