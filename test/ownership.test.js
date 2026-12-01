const { test } = require("node:test");
const assert = require("node:assert");
const { violations, listedFiles, matches } = require("../scripts/check-ownership");
const rules = require("../docs/build/ownership.json");

test("globs: ** crosses folders, * does not", () => {
  assert.ok(matches("lib/db/pg/driver.js", ["lib/db/**"]));
  assert.ok(!matches("lib/db/pg/driver.js", ["lib/db/*"]));
  assert.ok(matches("server.js", ["server.js"]));
  assert.ok(!matches("xserver.js", ["server.js"]));
});

test("a lane edits its own files and the notes file", () => {
  assert.deepEqual(violations({ files: ["test/golden/aapl.json", "AGENT_NOTES.md"], lane: "B", rules }), []);
});

test("a lane cannot edit another lane's or a shared file", () => {
  assert.deepEqual(violations({ files: ["lib/db/index.js", "server.js"], lane: "B", rules }), ["lib/db/index.js", "server.js"]);
});

test("lane A may edit shared files", () => {
  assert.deepEqual(violations({ files: ["server.js", "docs/build/RULES.md"], lane: "A", rules }), []);
});

test("files listed in the PR body are allowed", () => {
  const body = "x\n## Files outside my lane (listed in the issue)\n- `routes/foo.js`\n- lib/bar.js\n\n## Checklist\n- [ ] a";
  assert.deepEqual(listedFiles(body), ["routes/foo.js", "lib/bar.js"]);
  assert.deepEqual(violations({ files: ["routes/foo.js", "lib/baz.js"], lane: "C", rules, body }), ["lib/baz.js"]);
});

test("template placeholders are not treated as files", () => {
  assert.deepEqual(listedFiles("## Files outside my lane\n-\n\n## Checklist"), []);
});
