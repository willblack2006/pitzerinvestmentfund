require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const adb = require("../lib/db");
const backup = require("../lib/backup");

// The app's own SQLite database (DB_PATH from tmpdb): its schema has the drill's tables.
async function liveDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pif-drill-test-"));
  await adb.run("DELETE FROM positions");
  await adb.run("INSERT INTO positions (symbol, shares, lastPrice, avgCost, totalCost, marketValue) VALUES ('AAA', 1, 1, 1, 1, 1), ('BBB', 1, 1, 1, 1, 1)");
  return { dir, dbPath: require("../db").path };
}

test("restore drill: newest SQLite snapshot passes integrity and row counts", async () => {
  const { dir, dbPath } = await liveDb();
  const bdir = path.join(dir, "backups");
  process.env.BACKUP_DIR = bdir;
  try {
    assert.strictEqual((await backup.restoreDrill({ dir: bdir })).ok, false, "no backup yet is reported");
    await backup.backupIfDue({ dbPath, now: new Date("2026-12-09T01:00:00Z") });
    const r = await backup.restoreDrill({ dir: bdir, now: new Date("2026-12-09T05:00:00Z") });
    assert.deepStrictEqual(r.problems, []);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.integrity, "ok");
    assert.deepStrictEqual(r.tables.positions, { backup: 2, live: 2 });
    assert.strictEqual(r.ageHours, 4);
    // the drill works on a temp copy: the snapshot itself is untouched and no temp folder is left behind
    assert.deepStrictEqual(fs.readdirSync(bdir).filter((f) => f.endsWith(".partial")), []);
  } finally { delete process.env.BACKUP_DIR; }
});

test("restore drill: a damaged snapshot fails the check", async () => {
  const { dir, dbPath } = await liveDb();
  const bdir = path.join(dir, "backups");
  process.env.BACKUP_DIR = bdir;
  try {
    await backup.backupIfDue({ dbPath, now: new Date("2026-12-09T01:00:00Z") });
    const file = path.join(bdir, backup.listBackups(bdir).at(-1));
    fs.writeFileSync(file, "not a database at all".padEnd(8192, "x"));
    const r = await backup.restoreDrill({ dir: bdir });
    assert.strictEqual(r.ok, false);
    assert.ok(r.problems.length >= 1);
  } finally { delete process.env.BACKUP_DIR; }
});
