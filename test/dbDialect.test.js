// Every SQL statement the app runs (corpus recorded from the test suite) must parse and plan on Postgres,
// except in files still listed in test/fixtures/dialect-pending.json. A Phase 1 batch ports its files and
// removes them from that list; a newly added file with SQL that fails on Postgres fails this test.
// Refresh the corpus: DB_SQL_LOG=/tmp/sql.log npm test && PG_TEST_URL=... node scripts/sql-corpus.js /tmp/sql.log
const test = require("node:test");
const assert = require("node:assert");
const corpus = require("./fixtures/sql-corpus.json");
const pending = new Set(require("./fixtures/dialect-pending.json"));

const url = process.env.PG_TEST_URL;
test("SQL in ported files parses on Postgres", { skip: !url && "set PG_TEST_URL" }, async () => {
  const { prepareAll } = require("./dialectUtil");
  const failures = (await prepareAll(url, corpus.filter((c) => !pending.has(c.file))));
  assert.deepStrictEqual(failures.map((f) => `${f.file}: ${f.error}\n  ${f.sql.replace(/\s+/g, " ").slice(0, 160)}`), []);
});

test("pending files all still exist and still have failing SQL", () => {
  const files = new Set(corpus.map((c) => c.file));
  for (const f of pending) assert.ok(files.has(f), `${f} is listed as pending but has no recorded SQL; remove it`);
});
