#!/usr/bin/env node
// Runs the whole test suite on Postgres: migrates a template database once, then every test file gets its
// own clone (test/helpers/pgPreload.mjs). Usage: PG_TEST_URL=postgres://... node scripts/pg-test-suite.js [test files]
const { spawnSync } = require("child_process");
const path = require("path");
const { Pool, Client } = require("pg");
const { migrate } = require("../lib/db/migrate");

const base = process.env.PG_TEST_URL;
if (!base) { console.error("Set PG_TEST_URL."); process.exit(2); }
const TEMPLATE = "pif_suite_template";

(async () => {
  const admin = new Client({ connectionString: base });
  admin.on("error", () => {});
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${TEMPLATE} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEMPLATE}`);
  const u = new URL(base); u.pathname = `/${TEMPLATE}`;
  const pool = new Pool({ connectionString: u.toString(), max: 1 });
  pool.on("error", () => {});
  console.log("migrated", await migrate(pool));
  await pool.end();
  // These test the SQLite facade and the SQLite/Postgres schema parity themselves; they run in the normal suite.
  const SQLITE_ONLY = new Set(["db.test.js", "dbSchemaParity.test.js", "dbDialect.test.js", "schwabMigration.test.js", "codemodDb.test.js", "backupDrill.test.js"]);
  const files = process.argv.length > 2 ? process.argv.slice(2) : require("fs").readdirSync(path.join(__dirname, "../test")).filter((f) => f.endsWith(".test.js") && !SQLITE_ONLY.has(f)).map((f) => `test/${f}`);
  const r = spawnSync(process.execPath, ["--test", ...files], {
    stdio: "inherit",
    env: { ...process.env, PG_SUITE_TEMPLATE: TEMPLATE, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ""} --import ${path.join(__dirname, "../test/helpers/pgPreload.mjs")}` },
  });
  for (const { datname } of (await admin.query("SELECT datname FROM pg_database WHERE datname LIKE 'pif_t\\_%'")).rows) {
    await admin.query(`DROP DATABASE IF EXISTS ${datname} WITH (FORCE)`).catch(() => {});
  }
  await admin.query(`DROP DATABASE IF EXISTS ${TEMPLATE} WITH (FORCE)`);
  await admin.end();
  process.exit(r.status ?? 1);
})().catch((e) => { console.error(e); process.exit(1); });
