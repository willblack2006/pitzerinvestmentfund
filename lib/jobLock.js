// Cross-instance lock for background jobs, so two app instances (a Render deploy overlap, or scale-out) don't both
// run the same job. A lease row per job (job, holder, expires_at) in the main database: it works the same on SQLite
// and Postgres and survives a crashed holder (the lease just expires). A session-level pg_advisory_lock would need a
// dedicated connection held for the whole job, which the pooled driver doesn't give us.
// Fails open: if the lock table can't be read (database trouble), the job runs as before.
// JOB_LOCKS=off disables it.
const crypto = require("node:crypto");
const adb = require("./db");

const HOLDER = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
const DEFAULT_TTL_MS = 30 * 60 * 1000;
let ready = null;

async function ensure() {
  if (ready) return ready;
  ready = (async () => { await adb.run("CREATE TABLE IF NOT EXISTS job_leases (job TEXT PRIMARY KEY, holder TEXT NOT NULL, expires_at TEXT NOT NULL)"); })();
  try { await ready; } catch (e) { ready = null; throw e; }
}

// true when this process now holds the lease.
async function acquire(job, { ttlMs = DEFAULT_TTL_MS, now = Date.now(), holder = HOLDER } = {}) {
  if (process.env.JOB_LOCKS === "off") return true;
  try {
    await ensure();
    const nowIso = new Date(now).toISOString(), until = new Date(now + ttlMs).toISOString();
    await adb.run(
      "INSERT INTO job_leases (job, holder, expires_at) VALUES (?, ?, ?) ON CONFLICT (job) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at WHERE job_leases.expires_at < ? OR job_leases.holder = excluded.holder",
      [job, holder, until, nowIso]);
    const row = await adb.one("SELECT holder FROM job_leases WHERE job = ?", [job]);
    return row?.holder === holder;
  } catch (err) {
    console.error(`[jobLock] ${job}: lock unavailable, running anyway:`, err.message);
    return true;
  }
}

async function release(job, { holder = HOLDER } = {}) {
  if (process.env.JOB_LOCKS === "off") return;
  try { await adb.run("DELETE FROM job_leases WHERE job = ? AND holder = ?", [job, holder]); } catch { /* lease expires on its own */ }
}

// Runs fn only if the lease is free; returns false when another instance holds it.
async function withLock(job, fn, opts) {
  if (!(await acquire(job, opts))) { console.warn(`[jobLock] ${job} is running on another instance, skipping`); return false; }
  try { await fn(); return true; } finally { await release(job, opts); }
}

module.exports = { acquire, release, withLock, HOLDER };
