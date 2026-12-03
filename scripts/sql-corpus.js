// Builds test/fixtures/sql-corpus.json from a DB_SQL_LOG file, i.e. every distinct SQL text (and the file that ran it)
// seen while the tests ran:   DB_SQL_LOG=/tmp/sql.log npm test && node scripts/sql-corpus.js /tmp/sql.log
// Also lists in test/fixtures/dialect-pending.json the source files whose SQL does not yet pass on Postgres (a batch
// removes its files from that list once they are ported; test/dbDialect.test.js enforces it).
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");
const { migrate } = require("../lib/db/migrate");
const { bind } = require("../lib/db/pg");

(async () => {
  const log = process.argv[2];
  const url = process.env.PG_TEST_URL;
  if (!log || !url) { console.error("usage: PG_TEST_URL=... node scripts/sql-corpus.js <log>"); process.exit(1); }
  const seen = new Map();
  for (const line of fs.readFileSync(log, "utf8").split("\n")) {
    if (!line) continue;
    const { sql, file } = JSON.parse(line);
    if (/^\s*(CREATE|ALTER|DROP|PRAGMA|BEGIN|COMMIT|ROLLBACK|VACUUM|ATTACH)\b/i.test(sql)) continue;
    seen.set(file + "\0" + sql, { file, sql });
  }
  const corpus = [...seen.values()].sort((a, b) => (a.file + a.sql < b.file + b.sql ? -1 : 1));
  const pending = new Set();
  const { prepareAll } = require("../test/dialectUtil");
  const failures = await prepareAll(url, corpus);
  failures.forEach((f) => pending.add(f.file));
  fs.mkdirSync(path.join(__dirname, "../test/fixtures"), { recursive: true });
  fs.writeFileSync(path.join(__dirname, "../test/fixtures/sql-corpus.json"), JSON.stringify(corpus, null, 1) + "\n");
  fs.writeFileSync(path.join(__dirname, "../test/fixtures/dialect-pending.json"), JSON.stringify([...pending].sort(), null, 1) + "\n");
  console.log(corpus.length, "statements,", failures.length, "fail on Postgres in", pending.size, "files");
})().catch((e) => { console.error(e); process.exit(1); });
