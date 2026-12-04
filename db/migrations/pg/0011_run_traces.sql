-- What produced each run: spec version, prompt hash, schema hash. Mirrors lib/schema/runTraces.js.
SET search_path = app, facts, cache, public;
ALTER TABLE app.agent_runs ADD COLUMN agentversion integer, ADD COLUMN prompthash text COLLATE "C", ADD COLUMN schemahash text COLLATE "C";
