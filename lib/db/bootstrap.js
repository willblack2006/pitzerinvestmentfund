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
  return { driver: "postgres", migrated };
}

module.exports = { bootstrap };
