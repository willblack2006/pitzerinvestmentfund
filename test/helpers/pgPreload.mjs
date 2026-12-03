// Loaded with `node --import` by scripts/pg-test-suite.js: gives each test file its own Postgres database,
// cloned from a migrated template, and switches the app to it. Leftover databases are dropped by the runner.
import pg from "pg";
import crypto from "node:crypto";

const base = process.env.PG_TEST_URL;
if (base && process.env.PG_SUITE_TEMPLATE) {
  const u = new URL(base);
  const name = `pif_t_${process.pid}_${crypto.randomBytes(3).toString("hex")}`;
  const admin = new pg.Client({ connectionString: base });
  admin.on("error", () => {});
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name} TEMPLATE ${process.env.PG_SUITE_TEMPLATE}`);
  await admin.end();
  u.pathname = `/${name}`;
  process.env.DB_DRIVER = "postgres";
  process.env.DATABASE_URL = u.toString();
}
