// Postgres backups the app can verify for itself (SQLite has lib/backup.js). Once a day every table in the `app`
// schema (members, positions, notes, theses, agent runs, ...) is written to gzip NDJSON files in a dated folder next to
// the other backups, with a manifest of row counts. The market-data caches (`cache`) and the SEC warehouse (`facts`)
// are rebuilt from their sources, so they are left out.
//
// "A backup you haven't restored is a hope": verify() loads each file back into a temporary table of the same shape and
// compares the counts, so a corrupt or empty export is caught the next time the nightly data checks run.
// This is on top of the host's own Postgres backups, not instead of them (see docs/build/cutover.md).
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const adb = require("./db");
const offsite = require("./offsiteBackup");

const PREFIX = "pg-";
const SCHEMA = "app";
const keepCount = () => Math.max(1, parseInt(process.env.BACKUP_KEEP, 10) || 3);
const backupDir = () => process.env.BACKUP_DIR || path.join(path.dirname(process.env.DB_PATH || path.join(__dirname, "..", "data", "pif.db")), "backups");
const ident = (s) => `"${String(s).replace(/"/g, '""')}"`;

const folders = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.startsWith(PREFIX) && fs.statSync(path.join(dir, f)).isDirectory()).sort() : []);

async function tables() {
  return (await adb.many("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ? AND table_type = 'BASE TABLE' ORDER BY 1", [SCHEMA])).map((r) => r.t);
}

// Writes a dated export unless one newer than minAgeMs exists. Returns { ran, dir?, tables?, rows? }.
async function backupIfDue({ now = new Date(), minAgeMs = 23 * 36e5, dir = backupDir() } = {}) {
  if (adb.driver !== "postgres") return { ran: false, reason: "not postgres" };
  fs.mkdirSync(dir, { recursive: true });
  const newest = folders(dir).at(-1);
  if (newest && now.getTime() - fs.statSync(path.join(dir, newest, "manifest.json")).mtimeMs < minAgeMs) return { ran: false };
  const name = `${PREFIX}${now.toISOString().replace(/[:.]/g, "-")}`;
  const tmp = path.join(dir, `${name}.partial`);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp);
  const manifest = { createdAt: now.toISOString(), schema: SCHEMA, tables: {} };
  let rows = 0;
  for (const t of await tables()) {
    const data = await adb.many(`SELECT row_to_json(x) AS j FROM ${SCHEMA}.${ident(t)} x`);
    const text = data.map((r) => (typeof r.j === "string" ? r.j : JSON.stringify(r.j))).join("\n");
    fs.writeFileSync(path.join(tmp, `${t}.ndjson.gz`), zlib.gzipSync(text));
    manifest.tables[t] = data.length; rows += data.length;
  }
  fs.writeFileSync(path.join(tmp, "manifest.json"), JSON.stringify(manifest, null, 1));
  fs.renameSync(tmp, path.join(dir, name));   // never leave a half-written folder that looks real
  const old = folders(dir).slice(0, -keepCount());
  for (const f of old) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  // Off-box copy: every file of the export, named <folder>-<file> under the day's key (lib/offsiteBackup.js). Never throws.
  const files = fs.readdirSync(path.join(dir, name)).map((f) => path.join(dir, name, f));
  await offsite.uploadBackups(files.map((f) => ({ file: f, name: `${name}-${path.basename(f)}` })), { now, day: now.toISOString().slice(0, 10) }).catch(() => {});
  return { ran: true, dir: name, tables: Object.keys(manifest.tables).length, rows, pruned: old.length };
}

const readLines = (file) => { const t = zlib.gunzipSync(fs.readFileSync(file)).toString("utf8"); return t ? t.split("\n") : []; };

// Restores the newest export into temporary tables (rolled back, nothing real is touched) and compares the counts.
// Returns { ok, dir, ageHours, tables, problems[] }; problems is empty when every table restored with its manifest count.
async function verify({ now = new Date(), dir = backupDir() } = {}) {
  const newest = folders(dir).at(-1);
  if (!newest) return { ok: false, dir: null, problems: ["no export exists yet"] };
  const base = path.join(dir, newest);
  const manifest = JSON.parse(fs.readFileSync(path.join(base, "manifest.json"), "utf8"));
  const problems = [];
  const live = new Set(await tables());
  for (const [t, expected] of Object.entries(manifest.tables)) {
    if (!live.has(t)) { problems.push(`${t}: no longer in the database (renamed or dropped since the export)`); continue; }
    let lines;
    try { lines = readLines(path.join(base, `${t}.ndjson.gz`)); } catch (err) { problems.push(`${t}: unreadable (${err.message})`); continue; }
    if (lines.length !== expected) { problems.push(`${t}: file has ${lines.length} rows, manifest says ${expected}`); continue; }
    let restored = -1;
    try {
      await adb.tx(async (x) => {
        await x.run(`CREATE TEMP TABLE _restore_check (LIKE ${SCHEMA}.${ident(t)} INCLUDING DEFAULTS) ON COMMIT DROP`);
        for (let i = 0; i < lines.length; i += 500) {
          await x.run(`INSERT INTO _restore_check SELECT * FROM jsonb_populate_recordset(NULL::${SCHEMA}.${ident(t)}, ?::jsonb)`, [`[${lines.slice(i, i + 500).join(",")}]`]);
        }
        restored = (await x.one("SELECT COUNT(*) AS n FROM _restore_check")).n;
      });
    } catch (err) { problems.push(`${t}: restore failed (${String(err.message).slice(0, 120)})`); continue; }
    if (Number(restored) !== expected) problems.push(`${t}: restored ${restored} of ${expected} rows`);
  }
  return { ok: !problems.length, dir: newest, ageHours: Math.round((now.getTime() - Date.parse(manifest.createdAt)) / 36e5), tables: Object.keys(manifest.tables).length, problems };
}

function schedule() {
  if (process.env.COLLECTORS === "off" || adb.driver !== "postgres") return;
  require("./platform/jobs").register("backup:pg", { everyMs: 6 * 36e5, delayMs: 25 * 60 * 1000, fn: () => backupIfDue() });
}

module.exports = { backupIfDue, verify, folders, backupDir, schedule };
