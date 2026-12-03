// Forward-only SQL migrations for Postgres: db/migrations/pg/NNNN_name.sql, applied in order, each in its own
// transaction, under an advisory lock so two booting instances cannot race. An applied file whose checksum
// changed is refused: never edit an applied file, add a new one.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DIR = path.join(__dirname, "../../db/migrations/pg");

function listMigrations(dir = DIR) {
  return fs.readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort().map((f) => {
    const sql = fs.readFileSync(path.join(dir, f), "utf8");
    return { version: Number(f.slice(0, 4)), name: f.slice(5, -4), file: f, sql, sha256: crypto.createHash("sha256").update(sql).digest("hex") };
  });
}

// pool: a pg Pool (or anything with connect()). Returns the versions applied by this call.
async function migrate(pool, dir = DIR) {
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('pif-migrate'))");
    await client.query("CREATE TABLE IF NOT EXISTS public.schema_migrations (version integer PRIMARY KEY, name text NOT NULL, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
    const done = new Map((await client.query("SELECT version, sha256 FROM public.schema_migrations")).rows.map((r) => [r.version, r.sha256]));
    const applied = [];
    for (const m of listMigrations(dir)) {
      if (done.has(m.version)) {
        if (done.get(m.version) !== m.sha256) throw new Error(`migration ${m.file} was edited after it was applied; add a new migration instead`);
        continue;
      }
      try {
        await client.query("BEGIN");
        await client.query(m.sql);
        await client.query("INSERT INTO public.schema_migrations (version, name, sha256) VALUES ($1, $2, $3)", [m.version, m.name, m.sha256]);
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        e.message = `migration ${m.file} failed: ${e.message}`;
        throw e;
      }
      applied.push(m.version);
    }
    return applied;
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext('pif-migrate'))").catch(() => {});
    client.release();
  }
}

module.exports = { migrate, listMigrations, DIR };
