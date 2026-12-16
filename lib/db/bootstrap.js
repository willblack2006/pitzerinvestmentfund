// Boot work that db.js does at require time on SQLite, done explicitly for Postgres:
// apply pending migrations, then insert default settings. Run once before the server listens.
// On SQLite it does nothing (db.js already created the tables and defaults when it was loaded).
const adb = require("./index");
const { DEFAULT_SETTINGS } = require("./defaults");

async function bootstrap() {
  if (adb.driver !== "postgres") return { driver: adb.driver, migrated: [] };
  const pg = require("./pg");
  const { migrate } = require("./migrate");
  const migrated = await migrate(pg.getPool());
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    await adb.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING", [key, value]);
  }
  // Built-in agents, one per workflow (the SQLite schema step does this in db.js). ON CONFLICT keeps member edits.
  const { BUILTINS, slugOf } = require("../schema/platform");
  for (const [workflow, name, description, icon] of BUILTINS) {
    await adb.run(`INSERT INTO agents (slug, name, description, icon, kind, workflow, visibility, spec)
      VALUES (?, ?, ?, ?, 'builtin', ?, 'team', '{"v":1}') ON CONFLICT (slug) DO NOTHING`, [slugOf(workflow), name, description, icon, workflow]);
  }
  await adb.run(`UPDATE agent_runs SET agentId = (SELECT a.id FROM agents a WHERE a.kind = 'builtin' AND a.workflow = agent_runs.workflow)
    WHERE agentId IS NULL AND workflow IN (SELECT workflow FROM agents WHERE kind = 'builtin')`);
  await require("./notifyCleanup").cleanupNotifyNoise();
  return { driver: "postgres", migrated };
}

module.exports = { bootstrap };
