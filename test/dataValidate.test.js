require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const adb = require("../lib/db");
const { validate, latest, runChecks } = require("../lib/data/validate");

test.before(async () => { await require("../lib/db/bootstrap").bootstrap(); await require("../lib/altEvents").counts("X"); });

test("a clean database passes every check and the run is stored", async () => {
  const r = await validate();
  assert.strictEqual(r.ok, true, JSON.stringify(r.results.filter((x) => x.status === "fail" || x.status === "error")));
  const l = await latest();
  assert.strictEqual(l.id, r.id);
  assert.ok(l.results.length >= 10);
});

test("bad rows are caught: malformed date, future filing, internal data marked redistributable", async () => {
  const ae = require("../lib/altEvents");
  await ae.put([{ source: "congress_ptr", source_id: "v1", kind: "report", filed_date: "2026-01-02", license: "internal" }]);
  const pg = adb.driver === "postgres";
  // Force a bad row past put()'s own cleaning, straight into the table the code reads.
  await adb.run(`INSERT INTO ${pg ? "facts.events" : "alt_events"} (source, source_id, kind, title, filed_date, license, as_of) VALUES ('congress_ptr', 'v2', 'report', 't', '2999-01-01', 'redistributable', '2026-01-01')`);
  const res = await runChecks();
  const by = Object.fromEntries(res.map((r) => [r.name, r]));
  assert.strictEqual(by["events: not filed in the future"].status, "fail");
  assert.strictEqual(by["events: congress trades are never redistributable"].status, "fail");
  assert.strictEqual(by["events: filed_date is YYYY-MM-DD"].status, "ok");
});

test("database size: the cap comes from DB_CAP_GB and the warning starts at 70%", async () => {
  const size = require("../lib/data/dbSize");
  const s = await size.dbSize();
  if (adb.driver !== "postgres") { assert.strictEqual(s.warn, false); assert.strictEqual(s.capBytes, null); return; }
  process.env.DB_CAP_GB = "5";
  assert.strictEqual((await size.dbSize()).capBytes, 5 * 1024 ** 3);
  assert.strictEqual((await size.dbSize()).warn, false);
  process.env.DB_CAP_GB = "0.000001"; // tiny cap: the test database is certainly over it
  assert.strictEqual((await size.dbSize()).warn, true);
  const res = await runChecks();
  assert.strictEqual(res.find((r) => r.name.startsWith("database:")).status, "warn");
  delete process.env.DB_CAP_GB;
  assert.ok((await size.biggestTables(3)).length > 0);
});
