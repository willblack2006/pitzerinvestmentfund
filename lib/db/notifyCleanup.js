// One-time (settings marker) cleanup for Postgres, run at boot by lib/db/bootstrap.js: agent-failure and data-check
// notices that non-admins still have unread are marked read (nothing deleted). On SQLite the same rule is
// lib/schema/zNotifyCleanup.js (sync, runs while db.js loads); migration 0023 does it for rows that exist when
// it is applied, this catches rows written afterwards by an older build before the marker was set.
const adb = require("./index");
const { sqlNow } = require("./time");
const MARKER = "notify_noise_cleanup_2026_12";

async function cleanupNotifyNoise() {
  if (await adb.one("SELECT 1 AS x FROM settings WHERE key = ?", [MARKER])) return false;
  await adb.run(`UPDATE notifications SET readAt = ? WHERE readAt IS NULL
    AND memberId NOT IN (SELECT id FROM members WHERE isAdmin = 1 AND active = 1)
    AND (type IN ('agentHealth', 'systemAlert', 'dataCheck') OR title LIKE 'Data check%' OR title LIKE '% failed % in a row' OR title LIKE '% failed %runs%')`, [sqlNow()]);
  await adb.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING", [MARKER, new Date().toISOString()]);
  return true;
}
module.exports = { cleanupNotifyNoise };
