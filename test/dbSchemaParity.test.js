// The SQLite schema and the Postgres migrations must describe the same tables and columns.
// Needs PG_TEST_URL (a superuser URL); it makes and drops its own throwaway database.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { listMigrations, migrate } = require("../lib/db/migrate");

test("migration files are numbered in strictly increasing order and are not empty", () => {
  const m = listMigrations(); // gaps are allowed (parallel branches reserve number ranges)
  m.forEach((x, i) => { if (i) assert.ok(x.version > m[i - 1].version, x.file); assert.ok(x.sql.trim().length > 0, x.file); });
});

const url = process.env.PG_TEST_URL;
test("Postgres schema matches the SQLite schema", { skip: !url && "set PG_TEST_URL" }, async (t) => {
  const { Client, Pool } = require("pg");
  const dbName = `parity_${process.pid}_${Date.now()}`;
  const admin = new Client({ connectionString: url }); await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  const u = new URL(url); u.pathname = "/" + dbName;
  const pool = new Pool({ connectionString: u.toString(), max: 2 });
  pool.on("error", () => {}); admin.on("error", () => {});
  t.after(async () => { await pool.end(); await admin.query(`DROP DATABASE ${dbName} WITH (FORCE)`); await admin.end(); });

  assert.deepStrictEqual(await migrate(pool), listMigrations().map((m) => m.version));
  assert.deepStrictEqual(await migrate(pool), [], "second run applies nothing");

  // SQLite side, in a child process so db.js opens a temp file
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "parity-"));
  const out = require("child_process").execFileSync(process.execPath, ["-e", `
    (async () => {
    const raw = require("./db"); await require("./lib/warehouse").attach();
    await require("./lib/securityMaster").ensureTables(); require("./lib/altEvents").DDL.forEach((s) => raw.exec(s));
    const res = {};
    for (const [d, m] of [["main","main"],["wh","wh"]]) for (const r of raw.prepare("SELECT name FROM "+m+".sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all())
      res[r.name] = raw.prepare("SELECT name FROM pragma_table_info('"+r.name+"', '"+d+"')").all().map((c) => c.name.toLowerCase()).sort();
    console.log(JSON.stringify(res)); process.exit(0);
    })();`],
    { cwd: path.join(__dirname, ".."), env: { ...process.env, DB_PATH: path.join(dir, "p.db"), WAREHOUSE_PATH: path.join(dir, "w.db"), DB_DRIVER: "" }, encoding: "utf8" });
  const sqlite = JSON.parse(out.trim().split("\n").pop());
  const pg = {};
  const { rows } = await pool.query("SELECT table_schema s, table_name t, column_name c FROM information_schema.columns WHERE table_schema IN ('app','facts','cache') ORDER BY 1,2,3");
  const owners = {};
  for (const r of rows) { (pg[r.t] ||= []).push(r.c); (owners[r.t] ||= new Set()).add(r.s); }
  for (const k of Object.keys(pg)) pg[k].sort();
  const renamed = { alt_events: "events" };
  for (const [name, cols] of Object.entries(sqlite)) {
    const target = renamed[name] || name;
    assert.ok(pg[target], `table ${name} is missing in Postgres`);
    assert.deepStrictEqual(pg[target], cols, `columns differ for ${name}`);
  }
  for (const [k, s] of Object.entries(owners)) assert.strictEqual(s.size, 1, `table name ${k} exists in several schemas`);
  // camelCase restore map must cover every camelCase column
  const known = require("../lib/db/pgNames.json");
  const raw = require("fs").readFileSync(path.join(__dirname, "../db/migrations/pg/0002_app.sql"), "utf8");
  for (const m of raw.matchAll(/^\s+([a-z]+[A-Z][A-Za-z0-9]*) /gm)) assert.strictEqual(known[m[1].toLowerCase()], m[1], `pgNames.json lacks ${m[1]}`);
});
