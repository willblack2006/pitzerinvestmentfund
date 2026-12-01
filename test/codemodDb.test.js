const { test } = require("node:test");
const assert = require("node:assert");
const { transform, splitArgs } = require("../scripts/codemod-db-calls");

const t = (src) => transform(src);

test("get/all/run become one/many/run; no args stays empty", () => {
  assert.equal(t('const r = db.prepare("SELECT 1").get();').out, 'const r = await adb.one("SELECT 1");');
  assert.equal(t('const r = db.prepare("SELECT * FROM a").all();').out, 'const r = await adb.many("SELECT * FROM a");');
  assert.equal(t('db.prepare("DELETE FROM a").run();').out, 'await adb.run("DELETE FROM a");');
});

test("positional args become an array; a named-params object is passed as is", () => {
  assert.equal(t('db.prepare("SELECT * FROM a WHERE x = ? AND y = ?").get(x, y);').out, 'await adb.one("SELECT * FROM a WHERE x = ? AND y = ?", [x, y]);');
  assert.equal(t('db.prepare("INSERT INTO a (x) VALUES (@x)").run(row);').out, 'await adb.run("INSERT INTO a (x) VALUES (@x)", row);');
  assert.equal(t('db.prepare("SELECT * FROM a WHERE x IN (?)").all([1, 2]);').out, 'await adb.many("SELECT * FROM a WHERE x IN (?)", [1, 2]);');
});

test("a single bare identifier is wrapped and flagged for a second look", () => {
  const r = t('db.prepare("SELECT * FROM a WHERE id = ?").get(id);');
  assert.equal(r.out, 'await adb.one("SELECT * FROM a WHERE id = ?", [id]);');
  assert.equal(r.review.length, 1);
});

test("a result used with . ?. or [ is parenthesized so await applies to the call", () => {
  assert.equal(t('const n = db.prepare("SELECT COUNT(*) c FROM a").get().c;').out, 'const n = (await adb.one("SELECT COUNT(*) c FROM a")).c;');
  assert.equal(t('const n = db.prepare("SELECT 1").get()?.x;').out, 'const n = (await adb.one("SELECT 1"))?.x;');
});

test("template-literal SQL with ${} and commas, and calls split over lines, are handled", () => {
  const src = 'const r = db.prepare(`\n  SELECT * FROM a WHERE x IN (${ids.map(() => "?").join(",")})\n`)\n  .all(...ids);';
  const r = t(src);
  assert.equal(r.converted, 1);
  assert.match(r.out, /^const r = await adb\.many\(`/);
  assert.match(r.out, /`, \[\.\.\.ids\]\);$/);
});

test("exec is converted; transaction, pragma and kept statements are listed for a human", () => {
  const r = t('db.exec("CREATE TABLE x (a)");\nconst tx = db.transaction((rows) => {});\nconst s = db.prepare("SELECT 1");\ndb.pragma("foreign_keys = ON");');
  assert.equal(r.converted, 1);
  assert.deepEqual(r.human.map((h) => h.line), [2, 3, 4]);
  assert.match(r.out, /^await adb\.exec\("CREATE TABLE x \(a\)"\);/);
});

test("splitArgs ignores commas inside brackets, strings and templates", () => {
  assert.deepEqual(splitArgs('a, f(b, c), "x,y", `p${q(1, 2)}`, [1, 2]').map((s) => s.trim()), ["a", "f(b, c)", '"x,y"', "`p${q(1, 2)}`", "[1, 2]"]);
});
