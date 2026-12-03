// Shared by test/dbDialect.test.js and scripts/sql-corpus.js: PREPARE each statement on a freshly migrated Postgres.
const { Pool, Client } = require("pg");
const { migrate } = require("../lib/db/migrate");
const { translate } = require("../lib/db/pg");

async function prepareAll(url, corpus) {
  const dbName = `dialect_${process.pid}_${Date.now()}`;
  const admin = new Client({ connectionString: url }); await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  const u = new URL(url); u.pathname = "/" + dbName;
  const pool = new Pool({ connectionString: u.toString(), max: 1, options: "-c search_path=app,facts,cache,public" });
  pool.on("error", () => {});   // a connection closed by the final DROP is not a failure
  admin.on("error", () => {});
  const failures = [];
  try {
    await migrate(pool);
    const c = await pool.connect();
    try {
      for (const [i, { file, sql }] of corpus.entries()) {
        if (/sqlite_master|pragma_table_info/i.test(sql)) continue;   // the SQLite branch of lib/db/introspect.js
        let text;
        try { text = translate(sql).text; } catch (e) { failures.push({ file, sql, error: e.message }); continue; }
        try { await c.query(`PREPARE s${i} AS ${text}`); await c.query(`DEALLOCATE s${i}`); }
        catch (e) { failures.push({ file, sql, error: e.message }); }
      }
    } finally { c.release(); }
  } finally { await pool.end(); await admin.query(`DROP DATABASE ${dbName} WITH (FORCE)`); await admin.end(); }
  return failures;
}
module.exports = { prepareAll };
