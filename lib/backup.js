// Automatic database backups. The live database is the fund's only copy of its holdings, trades,
// notes and members, so a snapshot is taken about once a day with SQLite's VACUUM INTO (a
// consistent copy, safe while the app is running) and the newest few are kept next to the
// database (on Render that's the attached disk, /data/backups). Hand-made backups in the same
// folder are never touched: only files named auto-pif-*.db are pruned.
const fs = require("fs");
const os = require("os");
const path = require("path");

const offsite = require("./offsiteBackup");
const adb = require("./db");

const PREFIX = "auto-pif-";
const DAY_MS = 24 * 60 * 60 * 1000;

const keepCount = () => Math.max(1, parseInt(process.env.BACKUP_KEEP, 10) || 3);

function backupDir(dbPath) {
  return process.env.BACKUP_DIR || path.join(path.dirname(dbPath), "backups");
}

function listBackups(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.startsWith(PREFIX) && f.endsWith(".db")).sort(); // names sort by time
}

// Takes a snapshot unless one newer than `minAgeMs` exists. Returns { ran, file?, pruned? }.
async function backupIfDue({ minAgeMs = DAY_MS - 60 * 60 * 1000, now = new Date(), dbPath = require("../db").path } = {}) {
  const dir = backupDir(dbPath);
  fs.mkdirSync(dir, { recursive: true });
  const existing = listBackups(dir);
  const newest = existing.at(-1);
  if (newest && now.getTime() - fs.statSync(path.join(dir, newest)).mtimeMs < minAgeMs) return { ran: false };
  const name = `${PREFIX}${now.toISOString().replace(/[:.]/g, "-")}.db`;
  const tmp = path.join(dir, `${name}.partial`);
  fs.rmSync(tmp, { force: true });
  await adb.run("VACUUM INTO ?", [tmp]);
  fs.renameSync(tmp, path.join(dir, name)); // never leave a half-written file that looks real
  const old = listBackups(dir).slice(0, -keepCount());
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
  // Off-box copy (lib/offsiteBackup.js). Never throws; a no-op unless OFFSITE_BACKUP_* is set.
  offsite.uploadBackups([path.join(dir, name)], { now }).catch(() => {});
  return { ran: true, file: name, pruned: old.length };
}

// Restore drill (SQLite): copies the newest snapshot to a temp folder, opens the copy (query_only), runs
// PRAGMA integrity_check and compares row counts of key tables with the live database. Returns
// { ok, file, ageHours, integrity, tables: { name: { backup, live } }, problems[] }. Only problems fail it;
// live counts may legitimately be higher or lower than the snapshot's (it is up to a day old).
const DRILL_TABLES = ["positions", "transactions", "settings", "nav_history"];
async function restoreDrill({ dir = backupDir(require("../db").path), now = new Date(), Database = require("libsql") } = {}) {
  const newest = listBackups(dir).at(-1);
  if (!newest) return { ok: false, file: null, problems: ["no backup exists yet"] };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pif-drill-"));
  const copy = path.join(tmpDir, "restore.db");
  let copyDb = null;
  try {
    fs.copyFileSync(path.join(dir, newest), copy);
    copyDb = new Database(copy);
    copyDb.exec("PRAGMA query_only = ON");
    const integrity = copyDb.prepare("PRAGMA integrity_check").all().map((r) => String(Object.values(r)[0]));
    const problems = [];
    if (integrity.length !== 1 || integrity[0] !== "ok") problems.push(`integrity_check: ${integrity.slice(0, 3).join("; ")}`);
    const tableNames = (rows) => new Set(rows.map((r) => r.name));
    const haveBackup = tableNames(copyDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all());
    const haveLive = tableNames(await adb.many("SELECT name FROM sqlite_master WHERE type = 'table'"));
    const tables = {};
    for (const t of DRILL_TABLES) {
      if (!haveLive.has(t)) continue; // not part of this schema (yet)
      if (!haveBackup.has(t)) { problems.push(`${t}: missing from the backup`); continue; }
      const backupRows = copyDb.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n;
      const liveRows = (await adb.one(`SELECT COUNT(*) AS n FROM "${t}"`)).n;
      tables[t] = { backup: backupRows, live: liveRows };
      if (backupRows === 0 && liveRows > 0) problems.push(`${t}: backup has 0 rows, live has ${liveRows}`);
    }
    // The snapshot's own time is in its name (auto-pif-<iso with : and . as -> .db); mtime is the fallback.
    const stamp = newest.match(/(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/);
    const madeAt = stamp ? Date.parse(`${stamp[1]}T${stamp[2]}:${stamp[3]}:${stamp[4]}.${stamp[5]}Z`) : fs.statSync(path.join(dir, newest)).mtimeMs;
    const ageHours = Math.round((now.getTime() - madeAt) / 36e5);
    return { ok: !problems.length, file: newest, ageHours, integrity: integrity[0], tables, problems };
  } catch (err) {
    return { ok: false, file: newest, problems: [`restore failed: ${String(err.message).slice(0, 200)}`] };
  } finally {
    try { copyDb?.close(); } catch { /* already closed */ }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// Scheduled like the Postgres drill (lib/backupPg.js schedule); a failing drill alerts the admins, at most every 12 h.
function schedule() {
  if (process.env.COLLECTORS === "off") return;
  require("./platform/jobs").register("backup:sqlite-drill", {
    everyMs: 6 * 36e5, delayMs: 35 * 60 * 1000,
    fn: async () => {
      const r = await restoreDrill();
      if (!r.file) { console.log("[backup] restore drill: no backup yet"); return r; }
      if (r.ok) { console.log(`[backup] restore drill ok: ${r.file} (${r.ageHours} h old, ${Object.keys(r.tables).length} tables checked)`); return r; }
      console.error("[backup] restore drill FAILED:", r.problems.join(" | "));
      await require("./adminAlert").notifyAdminsLimited("backup:sqlite-drill", 12 * 36e5, {
        title: "Database restore check failed", body: `The newest database backup (${r.file}) did not pass the restore check: ${r.problems.join("; ")}`.slice(0, 500), link: "#/data-health",
      }).catch(() => {});
      return r;
    },
  });
}

module.exports = { backupIfDue, listBackups, backupDir, restoreDrill, schedule };
