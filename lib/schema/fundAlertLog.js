// Which fund alerts already went out, so each item alerts once (lib/fundAlerts.js). Mirrors db/migrations/pg/0014_fund_alert_log.sql.
module.exports = function apply(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS fund_alert_log (key TEXT PRIMARY KEY, created_at TEXT NOT NULL)`);
};
