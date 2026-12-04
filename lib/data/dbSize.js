// How full the database is (Postgres only; SQLite sits on a disk whose size the app can't see). The storage cap is
// the plan's disk size: setting from env DB_CAP_GB (default 5). A warning shows from 70%.
const adb = require("../db");

const WARN_AT = 0.7;
const capBytes = () => Math.round((Number(process.env.DB_CAP_GB) > 0 ? Number(process.env.DB_CAP_GB) : 5) * 1024 ** 3);

async function dbSize() {
  if (adb.driver !== "postgres") return { driver: adb.driver, bytes: null, capBytes: null, pct: null, warn: false };
  const bytes = Number((await adb.one("SELECT pg_database_size(current_database()) AS b")).b);
  const cap = capBytes();
  return { driver: "postgres", bytes, capBytes: cap, pct: bytes / cap, warn: bytes / cap >= WARN_AT };
}

// Biggest tables first, for "what is filling the database".
async function biggestTables(limit = 8) {
  if (adb.driver !== "postgres") return [];
  return (await adb.many(`SELECT n.nspname || '.' || c.relname AS name, pg_total_relation_size(c.oid) AS bytes
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'r' AND n.nspname IN ('app','facts','cache') ORDER BY bytes DESC LIMIT ?`, [limit])).map((r) => ({ name: r.name, bytes: Number(r.bytes) }));
}

module.exports = { dbSize, biggestTables, WARN_AT };
