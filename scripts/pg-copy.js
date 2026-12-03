#!/usr/bin/env node
// Copies the data in the SQLite files (pif.db + warehouse.db) into an already migrated Postgres database.
//   DATABASE_URL=postgres://... node scripts/pg-copy.js [--db data/pif.db] [--wh data/warehouse.db] [--reset] [--dry-run]
// Safe to re-run with --reset (empties each target table first). Without it, a non-empty target table is skipped.
// Then run scripts/pg-verify.js. Reads the SQLite files read-only; never writes to them.
const fs = require("fs");
const path = require("path");
const Database = require("libsql");
const { Pool } = require("pg");
const { sourceFor } = require("../lib/db/copyMap");
const { migrate } = require("../lib/db/migrate");

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const flag = (n) => process.argv.includes(`--${n}`);
const dbPath = arg("db", process.env.DB_PATH || path.join(__dirname, "../data/pif.db"));
const whPath = arg("wh", process.env.WAREHOUSE_PATH || path.join(path.dirname(dbPath), "warehouse.db"));
const url = process.env.DATABASE_URL || process.env.PG_URL;
if (!url) { console.error("Set DATABASE_URL to the Postgres URL."); process.exit(2); }

const open = (p) => (fs.existsSync(p) ? new Database(p, { readonly: true }) : null);
const files = { main: open(dbPath), wh: open(whPath) };
if (!files.main) { console.error(`No SQLite file at ${dbPath}`); process.exit(2); }
const has = (file, t) => !!files[file]?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
const BATCH = 400;

(async () => {
  const pool = new Pool({ connectionString: url, max: 2, ssl: process.env.PG_SSL === "1" ? { rejectUnauthorized: false } : undefined });
  pool.on("error", () => {});
  if (!flag("dry-run")) { const applied = await migrate(pool); if (applied.length) console.log(`applied migrations ${applied.join(", ")}`); }
  const tables = (await pool.query(`SELECT table_schema AS s, table_name AS t FROM information_schema.tables
    WHERE table_schema IN ('app','facts','cache') AND table_type = 'BASE TABLE'`)).rows;
  const fks = (await pool.query(`SELECT tc.table_schema AS s, tc.table_name AS t, ccu.table_schema AS rs, ccu.table_name AS rt
    FROM information_schema.table_constraints tc JOIN information_schema.constraint_column_usage ccu USING (constraint_name, constraint_schema)
    WHERE tc.constraint_type = 'FOREIGN KEY'`)).rows;
  // parents before children
  const key = (s, t) => `${s}.${t}`;
  const deps = new Map(tables.map((x) => [key(x.s, x.t), new Set()]));
  for (const f of fks) if (key(f.s, f.t) !== key(f.rs, f.rt) && deps.has(key(f.s, f.t))) deps.get(key(f.s, f.t)).add(key(f.rs, f.rt));
  const order = [], seen = new Set();
  const visit = (k) => { if (seen.has(k) || !deps.has(k)) return; seen.add(k); for (const d of deps.get(k)) visit(d); order.push(k); };
  for (const k of [...deps.keys()].sort()) visit(k);

  if (flag("reset") && !flag("dry-run")) {
    for (const k of order) { const [s, t] = k.split("."); await pool.query(`TRUNCATE ${s}."${t}" RESTART IDENTITY CASCADE`); }
  }

  const report = [];
  for (const k of order) {
    const [schema, table] = k.split(".");
    const src = sourceFor(schema, table, has);
    if (!src) { report.push([k, "no source", 0]); continue; }
    const cols = (await pool.query(`SELECT column_name AS n, data_type AS d, is_identity AS i FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 ORDER BY ordinal_position`, [schema, table])).rows;
    const srcCols = files[src.file].prepare(`PRAGMA table_info(${src.table})`).all().map((c) => c.name);
    const byLower = new Map(srcCols.map((c) => [c.toLowerCase(), c]));
    const use = cols.filter((c) => byLower.has(c.n.toLowerCase()));
    if (!use.length) { report.push([k, "no common columns", 0]); continue; }
    const total = files[src.file].prepare(`SELECT COUNT(*) AS c FROM ${src.table}${src.where ? ` WHERE ${src.where}` : ""}`).get().c;
    if (flag("dry-run")) { report.push([k, `would copy from ${src.file}.${src.table}`, total]); continue; }
    if ((await pool.query(`SELECT 1 FROM ${schema}."${table}" LIMIT 1`)).rowCount) { report.push([k, "target not empty, skipped (use --reset)", 0]); continue; }
    const sel = use.map((c) => `"${byLower.get(c.n.toLowerCase())}"`).join(", ");
    const rows = files[src.file].prepare(`SELECT ${sel} FROM ${src.table}${src.where ? ` WHERE ${src.where}` : ""}`).raw().all();
    const conv = use.map((c) => {
      if (c.d === "boolean") return (v) => (v == null ? null : !!v);
      if (c.n === "id" && src.idOffset) return (v) => (v == null ? null : Number(v) + src.idOffset);
      return (v) => (v === undefined ? null : v);
    });
    const hasIdentity = use.some((c) => c.i === "YES");
    let n = 0;
    for (let i = 0; i < rows.length; i += BATCH) {
      const chunk = rows.slice(i, i + BATCH), params = [];
      const values = chunk.map((r) => `(${r.map((v, j) => { params.push(conv[j](v)); return `$${params.length}`; }).join(",")})`).join(",");
      const r = await pool.query(`INSERT INTO ${schema}."${table}" (${use.map((c) => `"${c.n}"`).join(",")}) ${hasIdentity ? "OVERRIDING SYSTEM VALUE " : ""}VALUES ${values} ON CONFLICT DO NOTHING`, params);
      n += r.rowCount;
    }
    for (const c of use.filter((x) => x.i === "YES")) {
      await pool.query(`SELECT setval(pg_get_serial_sequence('${schema}."${table}"', '${c.n}'), GREATEST((SELECT COALESCE(MAX("${c.n}"), 0) FROM ${schema}."${table}"), ${src.idOffset || 0}) + 1, false)`);
    }
    report.push([k, `copied from ${src.file}.${src.table}${n < rows.length ? ` (${rows.length - n} duplicates dropped)` : ""}`, n]);
  }
  for (const [k, msg, n] of report) console.log(`${k.padEnd(40)} ${String(n).padStart(8)}  ${msg}`);
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
