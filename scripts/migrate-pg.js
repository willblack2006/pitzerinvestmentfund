// node scripts/migrate-pg.js : apply pending Postgres migrations to DATABASE_URL.
const { Pool } = require("pg");
const { migrate } = require("../lib/db/migrate");
(async () => {
  const url = process.env.DATABASE_URL || process.env.PG_URL;
  if (!url) { console.error("DATABASE_URL is not set"); process.exit(1); }
  const pool = new Pool({ connectionString: url, max: 1, ssl: process.env.PG_SSL === "1" ? { rejectUnauthorized: false } : undefined });
  try { const v = await migrate(pool); console.log(v.length ? `applied ${v.join(", ")}` : "up to date"); }
  finally { await pool.end(); }
})().catch((e) => { console.error(e.message); process.exit(1); });
