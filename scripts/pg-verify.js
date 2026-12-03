#!/usr/bin/env node
// Compares the SQLite files with the Postgres database after scripts/pg-copy.js: row counts for every table,
// plus per numeric column the sum and the non-null count. Exits 1 on any difference.
//   DATABASE_URL=postgres://... node scripts/pg-verify.js [--db data/pif.db] [--wh data/warehouse.db]
const fs = require("fs");
const path = require("path");
const Database = require("libsql");
const { Pool } = require("pg");
const { sourceFor } = require("../lib/db/copyMap");

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const dbPath = arg("db", process.env.DB_PATH || path.join(__dirname, "../data/pif.db"));
const whPath = arg("wh", process.env.WAREHOUSE_PATH || path.join(path.dirname(dbPath), "warehouse.db"));
const url = process.env.DATABASE_URL || process.env.PG_URL;
if (!url) { console.error("Set DATABASE_URL to the Postgres URL."); process.exit(2); }
const open = (p) => (fs.existsSync(p) ? new Database(p, { readonly: true }) : null);
const files = { main: open(dbPath), wh: open(whPath) };
if (!files.main) { console.error(`No SQLite file at ${dbPath}`); process.exit(2); }
const has = (file, t) => !!files[file]?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
const NUMERIC = new Set(["integer", "bigint", "smallint", "double precision", "numeric", "real"]);

(async () => {
  const pool = new Pool({ connectionString: url, max: 1, ssl: process.env.PG_SSL === "1" ? { rejectUnauthorized: false } : undefined });
  pool.on("error", () => {});
  const tables = (await pool.query(`SELECT table_schema AS s, table_name AS t FROM information_schema.tables
    WHERE table_schema IN ('app','facts','cache') AND table_type = 'BASE TABLE' ORDER BY 1, 2`)).rows;
  let bad = 0, checked = 0;
  for (const { s, t } of tables) {
    const src = sourceFor(s, t, has);
    if (!src) continue;
    const where = src.where ? ` WHERE ${src.where}` : "";
    const sc = files[src.file].prepare(`SELECT COUNT(*) AS c FROM ${src.table}${where}`).get().c;
    const pc = Number((await pool.query(`SELECT COUNT(*) AS c FROM ${s}."${t}"`)).rows[0].c);
    checked++;
    if (sc !== pc) { bad++; console.log(`COUNT  ${s}.${t}: sqlite ${sc}, postgres ${pc}`); continue; }
    if (!sc) continue;
    const cols = (await pool.query(`SELECT column_name AS n, data_type AS d FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2`, [s, t])).rows;
    const srcCols = new Map(files[src.file].prepare(`PRAGMA table_info(${src.table})`).all().map((c) => [c.name.toLowerCase(), c.name]));
    for (const c of cols.filter((x) => NUMERIC.has(x.d) && srcCols.has(x.n.toLowerCase()) && !(src.idOffset && x.n === "id"))) {
      const sn = srcCols.get(c.n.toLowerCase());
      const a = files[src.file].prepare(`SELECT COALESCE(SUM("${sn}"), 0) AS sum, COUNT("${sn}") AS n FROM ${src.table}${where}`).get();
      const b = (await pool.query(`SELECT COALESCE(SUM("${c.n}"), 0) AS sum, COUNT("${c.n}") AS n FROM ${s}."${t}"`)).rows[0];
      const off = Math.abs(Number(a.sum) - Number(b.sum)) > 1e-6 * Math.max(1, Math.abs(Number(a.sum)));
      if (off || Number(a.n) !== Number(b.n)) { bad++; console.log(`COLUMN ${s}.${t}.${c.n}: sqlite sum ${a.sum} n ${a.n}, postgres sum ${b.sum} n ${b.n}`); }
    }
  }
  console.log(bad ? `${bad} difference(s) in ${checked} tables.` : `OK: ${checked} tables match (row counts and numeric column sums).`);
  await pool.end();
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
