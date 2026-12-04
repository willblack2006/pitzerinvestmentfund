// One compact row per stock per trading day from the Finviz universe pull (Phase 2b): for movers and trends over time.
// Mirrors db/migrations/pg/0012_screen_history.sql. Vendor data, so kept 400 days. Idempotent.
module.exports = function apply(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS screen_history (
      day TEXT NOT NULL,
      symbol TEXT NOT NULL,
      price REAL,
      change_pct REAL,
      volume REAL,
      market_cap REAL,
      pe REAL,
      PRIMARY KEY (day, symbol)
    );
    CREATE INDEX IF NOT EXISTS screen_history_by_symbol ON screen_history (symbol, day);
  `);
};
