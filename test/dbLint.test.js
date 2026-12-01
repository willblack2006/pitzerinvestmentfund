const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { findUnawaited } = require("../lib/db/lint");

test("lint flags a dropped adb promise and accepts awaited, returned and arrow uses", () => {
  const src = [
    "const a = await adb.one('x');",
    "return adb.many('x');",
    "const f = () => adb.run('x');",
    "const row = adb.one('x');",
    "adb.run('x');",
    "const ps = [adb.one('x')]; // adb-ok collected below",
    "await Promise.all([adb.one('x'), adb.one('y')]);",
  ].join("\n");
  assert.deepEqual(findUnawaited(src).map((b) => b.line), [4, 5, 7]);
});

test("the second adb call inside Promise.all([...]) on one line needs an adb-ok marker", () => {
  assert.equal(findUnawaited("await Promise.all([adb.one('x'), adb.one('y')]); // adb-ok").length, 0);
});

test("no file under lib/ or routes/ drops an adb promise", () => {
  const files = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith(".js") && files.push(path.join(d, e.name))));
  ["lib", "routes"].forEach((d) => walk(path.join(__dirname, "..", d)));
  const found = files.flatMap((f) => findUnawaited(fs.readFileSync(f, "utf8")).map((b) => `${path.relative(path.join(__dirname, ".."), f)}:${b.line} ${b.text}`));
  assert.deepEqual(found, []);
});
