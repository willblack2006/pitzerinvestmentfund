// What produced each run (Phase 5a): the agent's spec version, a hash of the system prompt and one of the output
// schema, so a trace can be tied to the exact prompt and model. Mirrors db/migrations/pg/0011_run_traces.sql.
module.exports = function apply(db, { addColumn } = {}) {
  if (!addColumn) return;
  addColumn("agent_runs", "agentVersion", "INTEGER");
  addColumn("agent_runs", "promptHash", "TEXT");
  addColumn("agent_runs", "schemaHash", "TEXT");
};
