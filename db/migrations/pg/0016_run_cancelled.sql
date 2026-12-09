-- A member can stop a run (POST /api/agents/runs/:id/cancel): agent_runs.status gains 'cancelled'.
-- The SQLite side widens the same CHECK in lib/schema/runStatus.js.
SET search_path = app, facts, cache, public;
ALTER TABLE app.agent_runs DROP CONSTRAINT IF EXISTS agent_runs_status_check;
ALTER TABLE app.agent_runs ADD CONSTRAINT agent_runs_status_check CHECK (status IN ('running','done','failed','refused','cancelled'));
