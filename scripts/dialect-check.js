// Check the SQL of specific files on Postgres, from a fresh recording:
//   DB_SQL_LOG=/tmp/sql.log npm test; PG_TEST_URL=... node scripts/dialect-check.js /tmp/sql.log routes/auth.js lib/notify.js
// Prints each failing statement; exits 1 if any. Also warns when a file has no recorded SQL (tests do not reach it).
const fs = require("fs");
const { prepareAll } = require("../test/dialectUtil");
(async () => {
  const [log, ...files] = process.argv.slice(2);
  if (!log || !files.length || !process.env.PG_TEST_URL) { console.error("usage: PG_TEST_URL=... node scripts/dialect-check.js <log> <file>..."); process.exit(2); }
  const seen = new Map();
  for (const line of fs.readFileSync(log, "utf8").split("\n")) {
    if (!line) continue;
    const { sql, file } = JSON.parse(line);
    if (!files.includes(file) || /^\s*(CREATE|ALTER|DROP|PRAGMA|BEGIN|COMMIT|ROLLBACK|VACUUM|ATTACH)\b/i.test(sql)) continue;
    seen.set(file + "\0" + sql, { file, sql });
  }
  for (const f of files) if (![...seen.values()].some((c) => c.file === f)) console.log(`note: no recorded SQL for ${f} (the tests never run it; read its SQL by hand)`);
  const failures = await prepareAll(process.env.PG_TEST_URL, [...seen.values()]);
  for (const f of failures) console.log(`FAIL ${f.file}: ${f.error}\n  ${f.sql.replace(/\s+/g, " ").slice(0, 200)}`);
  console.log(`${seen.size} statements checked, ${failures.length} fail`);
  process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
