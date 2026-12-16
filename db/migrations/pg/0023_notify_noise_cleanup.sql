-- One-time: agent-failure and data-check notices that non-admins still have unread are marked read (nothing deleted).
-- Mirrors lib/schema/zNotifyCleanup.js.
SET search_path = app, facts, cache, public;
UPDATE app.notifications SET readAt = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') WHERE readAt IS NULL
  AND memberId NOT IN (SELECT id FROM app.members WHERE isAdmin = 1 AND active = 1)
  AND (type IN ('agentHealth', 'systemAlert', 'dataCheck') OR title LIKE 'Data check%' OR title LIKE '% failed % in a row' OR title LIKE '% failed %runs%');
