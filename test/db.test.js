const { test } = require("node:test");
const assert = require("node:assert");
process.env.DB_PATH = require("path").join(require("os").tmpdir(), `pif-adb-${process.pid}.db`);
const raw = require("../db");
const adb = require("../lib/db");

raw.exec("CREATE TABLE IF NOT EXISTS adb_t (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, n REAL)");
const names = async () => (await adb.many("SELECT name FROM adb_t ORDER BY id")).map((r) => r.name);

test("one returns a row or null; many returns an array; both match db.prepare", async () => {
  await adb.run("INSERT INTO adb_t (name, n) VALUES (@name, @n)", { name: "a", n: 1.5 });
  assert.deepEqual(await adb.one("SELECT name, n FROM adb_t WHERE name = @name", { name: "a" }), raw.prepare("SELECT name, n FROM adb_t WHERE name = @name").get({ name: "a" }));
  assert.equal(await adb.one("SELECT * FROM adb_t WHERE name = ?", ["nope"]), null);
  assert.deepEqual(await adb.many("SELECT name FROM adb_t WHERE name = ?", ["nope"]), []);
  assert.deepEqual(await adb.many("SELECT name FROM adb_t"), raw.prepare("SELECT name FROM adb_t").all());
});

test("run reports changes and the new row id; named and positional params both work", async () => {
  const r = await adb.run("INSERT INTO adb_t (name) VALUES (?)", ["b"]);
  assert.equal(r.changes, 1);
  assert.ok(Number(r.lastInsertRowid) > 0);
  assert.equal((await adb.run("UPDATE adb_t SET n = @n WHERE name = @name", { n: 2, name: "b" })).changes, 1);
  assert.equal((await adb.one("SELECT n FROM adb_t WHERE name = 'b'")).n, 2);
});

test("a missing named parameter rejects", async () => {
  await assert.rejects(adb.one("SELECT * FROM adb_t WHERE name = @name", {}), /Missing named parameter/);
});

test("tx commits, and calls made through adb inside it join the transaction", async () => {
  const out = await adb.tx(async (t) => {
    await t.run("INSERT INTO adb_t (name) VALUES (?)", ["tx1"]);
    await adb.run("INSERT INTO adb_t (name) VALUES (?)", ["tx2"]);
    return (await t.many("SELECT name FROM adb_t WHERE name LIKE 'tx%'")).length;
  });
  assert.equal(out, 2);
  assert.ok((await names()).includes("tx2"));
});

test("tx rolls back when the callback throws, and the error comes through", async () => {
  await assert.rejects(adb.tx(async (t) => { await t.run("INSERT INTO adb_t (name) VALUES (?)", ["gone"]); throw new Error("boom"); }), /boom/);
  assert.ok(!(await names()).includes("gone"));
});

test("a failing statement inside tx rolls everything back", async () => {
  await assert.rejects(adb.tx(async (t) => { await t.run("INSERT INTO adb_t (name) VALUES (?)", ["gone2"]); await t.run("INSERT INTO no_such_table VALUES (1)"); }));
  assert.ok(!(await names()).includes("gone2"));
});

test("other requests wait for an open transaction instead of seeing or joining it", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const txp = adb.tx(async (t) => { await t.run("INSERT INTO adb_t (name) VALUES (?)", ["held"]); await gate; throw new Error("abort"); });
  const outside = adb.many("SELECT name FROM adb_t WHERE name = 'held'");   // queued behind the tx
  await new Promise((r) => setTimeout(r, 20));
  release();
  await assert.rejects(txp, /abort/);
  assert.deepEqual(await outside, []);   // saw the state after rollback, never the uncommitted row
});

test("tx cannot be nested; the driver is sqlite by default; unknown drivers are refused; postgres needs DATABASE_URL", async () => {
  await assert.rejects(adb.tx(async () => adb.tx(async () => {})), /nested/);
  assert.equal(adb.driver, "sqlite");
  process.env.DB_DRIVER = "mysql";
  try { await assert.rejects(adb.one("SELECT 1"), /not implemented/); } finally { delete process.env.DB_DRIVER; }
  process.env.DB_DRIVER = "postgres";
  const saved = [process.env.DATABASE_URL, process.env.PG_URL]; delete process.env.DATABASE_URL; delete process.env.PG_URL;
  try { await assert.rejects(adb.one("SELECT 1"), /DATABASE_URL/); } finally { delete process.env.DB_DRIVER; if (saved[0]) process.env.DATABASE_URL = saved[0]; if (saved[1]) process.env.PG_URL = saved[1]; }
});

test("the tx object is closed after the tx ends: a stray timer cannot write or join a later tx", async () => {
  let stray;
  await adb.tx(async (t) => { stray = t; });
  await assert.rejects(stray.run("INSERT INTO adb_t (name) VALUES (?)", ["leak"]), /closed/);
  await assert.rejects(adb.tx(async (t) => { setTimeout(() => {}, 0); throw new Error("x"); }), /x/);
  assert.ok(!(await names()).includes("leak"));
});

test("a tx that runs too long is rolled back and rejected, and the queue keeps moving", async () => {
  process.env.TX_TIMEOUT_MS = "50";
  try {
    await assert.rejects(adb.tx(async (t) => { await t.run("INSERT INTO adb_t (name) VALUES (?)", ["slow"]); await new Promise((r) => setTimeout(r, 200)); }), /timed out/);
  } finally { delete process.env.TX_TIMEOUT_MS; }
  assert.ok(!(await names()).includes("slow"));
  assert.equal((await adb.one("SELECT 1 AS x")).x, 1);
});

test("an array with @named SQL is refused instead of binding by position", async () => {
  await assert.rejects(adb.one("SELECT * FROM adb_t WHERE name = @a AND n = @b", ["a", 1]), /object for @named/);
});

test("a statement that threw (UNIQUE) does not poison later calls with the same SQL", async () => {
  await adb.exec("CREATE TABLE IF NOT EXISTS adb_u (name TEXT UNIQUE)");
  await adb.run("INSERT INTO adb_u (name) VALUES (?)", ["a"]);
  await assert.rejects(adb.run("INSERT INTO adb_u (name) VALUES (?)", ["a"]), /UNIQUE/);
  await adb.run("INSERT INTO adb_u (name) VALUES (?)", ["b"]);
  assert.equal((await adb.many("SELECT name FROM adb_u ORDER BY name")).length, 2);
});
