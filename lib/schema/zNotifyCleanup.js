// One-time: agent-failure and data-check notices were sent to every member. They are admin-only now (lib/notify.js
// ADMIN_ONLY), so mark the ones non-admins still have unread as read. Nothing is deleted. Mirrors
// db/migrations/pg/0023_notify_noise_cleanup.sql; the settings marker keeps it from running twice.
module.exports = function apply(db) {
  if (db.prepare("SELECT 1 AS x FROM settings WHERE key = 'notify_noise_cleanup_2026_12'").get()) return;
  db.exec(`UPDATE notifications SET readAt = datetime('now') WHERE readAt IS NULL
    AND memberId NOT IN (SELECT id FROM members WHERE isAdmin = 1 AND active = 1)
    AND (type IN ('agentHealth', 'systemAlert', 'dataCheck') OR title LIKE 'Data check%' OR title LIKE '% failed % in a row' OR title LIKE '% failed %runs%')`);
  db.prepare("INSERT INTO settings (key, value) VALUES ('notify_noise_cleanup_2026_12', ?) ON CONFLICT(key) DO NOTHING").run(new Date().toISOString());
};
