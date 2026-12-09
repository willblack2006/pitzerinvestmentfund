// agent_runs.status gains 'cancelled' (Stop button). SQLite can't alter a CHECK, so an older database has its stored
// table definition edited in place (the supported way to relax a CHECK: nothing in the rows changes).
// Idempotent. New databases get the wider CHECK from db.js.
module.exports = function apply(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agent_runs'").get();
  if (!row || /'cancelled'/.test(row.sql)) return;
  const next = row.sql.replace("'failed','refused')", "'failed','refused','cancelled')");
  if (next === row.sql) return;
  const version = db.prepare("PRAGMA schema_version").get().schema_version;
  db.exec("PRAGMA writable_schema = ON");
  db.prepare("UPDATE sqlite_master SET sql = ? WHERE type = 'table' AND name = 'agent_runs'").run(next);
  db.exec(`PRAGMA schema_version = ${version + 1}`);
  db.exec("PRAGMA writable_schema = OFF");
};
