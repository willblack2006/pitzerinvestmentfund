-- Which fund alerts already went out. Mirrors lib/schema/fundAlertLog.js.
SET search_path = app, facts, cache, public;
CREATE TABLE app.fund_alert_log (
  key text COLLATE "C" PRIMARY KEY,
  created_at text COLLATE "C" NOT NULL
);
