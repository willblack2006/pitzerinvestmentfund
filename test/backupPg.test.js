require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const adb = require("../lib/db");

// Postgres only: the export reads the `app` schema and the restore check uses temporary tables.
const pg = adb.driver === "postgres";

test("backup: export every app table, restore it into temp tables, and catch a damaged file", { skip: !pg && "Postgres only" }, async () => {
  await require("../lib/db/bootstrap").bootstrap();
  await adb.run("INSERT INTO positions (symbol, shares, lastPrice, avgCost, totalCost, marketValue) VALUES ('BKP1', 1, 10, 10, 10, 10), ('BKP2', 2, 20, 20, 40, 40) ON CONFLICT (symbol) DO NOTHING");
  const bk = require("../lib/backupPg");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pif-pgbackup-"));
  const now = new Date();
  const r = await bk.backupIfDue({ now, dir });
  assert.ok(r.ran && r.tables > 10 && r.rows >= 2);
  assert.deepStrictEqual((await bk.backupIfDue({ now, dir })).ran, false, "one a day");
  const v = await bk.verify({ now, dir });
  assert.deepStrictEqual(v.problems, []);
  assert.ok(v.ok);
  // Damage the positions file: the manifest count no longer matches.
  const folder = path.join(dir, bk.folders(dir).at(-1));
  fs.writeFileSync(path.join(folder, "positions.ndjson.gz"), require("node:zlib").gzipSync(JSON.stringify({ symbol: "ONLY" })));
  const bad = await bk.verify({ now, dir });
  assert.ok(!bad.ok);
  assert.match(bad.problems[0], /positions: file has 1 rows/);
  // Old exports are pruned beyond BACKUP_KEEP.
  process.env.BACKUP_KEEP = "1";
  await bk.backupIfDue({ now: new Date(now.getTime() + 2 * 864e5), dir });
  assert.strictEqual(bk.folders(dir).length, 1);
  delete process.env.BACKUP_KEEP;
});
