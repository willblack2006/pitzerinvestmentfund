# Porting guide: moving a file from `db.prepare` to the async `adb` facade

Read `docs/build/phase1-contract.md` sections (b) and (c) first. This is the short recipe every porting batch (P1-04 to P1-16) follows.

## Per file
1. `node scripts/codemod-db-calls.js <file>` shows a preview; `--write` applies it. Read every line of the result and the "human" and "check" notes.
2. Add `const adb = require("../lib/db");` (path as needed). Keep the name `adb`: the lint test looks for it. Remove `const db = require("../db")` when nothing else in the file uses it.
3. Make every function that now contains `await` `async`, and `await` every caller (in other files too: add `async`/`await` only, and list those files in the PR under "Files outside my lane"). Express 5 handles rejected async handlers, so route handlers can just be `async`.
4. `db.transaction(fn)` becomes `await adb.tx(async (t) => {...})`. Inside, use `t.one/many/run` and `await` only database calls (no fetch, no timers, no file reads: do those before the tx). Nothing outside `t` may be awaited inside it except `adb` itself.
5. Calls inside `forEach/map/filter` callbacks become `for...of` loops (or `Promise.all` where order does not matter, marked `// adb-ok`). The lint test (`test/dbLint.test.js`) fails on a dropped `adb.` promise.
6. Translate the SQLite-isms with the table in contract section (b), and write SQL that runs on both SQLite and Postgres:
   - `datetime('now')` in queries becomes a bound `@now` from `lib/db/time.js` (`sqlNow()`), `date('now')` a bound `sqlNow().slice(0,10)`.
   - `INSERT OR IGNORE` becomes `ON CONFLICT (...) DO NOTHING`; `INSERT OR REPLACE` becomes `ON CONFLICT (...) DO UPDATE SET ...`.
   - `info.lastInsertRowid` becomes `INSERT ... RETURNING id` with `adb.one`.
   - `LIKE` becomes `lower(col) LIKE lower(?)`. Two-argument `MAX(a,b)` becomes a `CASE`. Add `NULLS FIRST/LAST` to ORDER BY on nullable columns. Every non-aggregated selected column must be in GROUP BY.
   - `String(e).includes("UNIQUE")` checks keep working (the Postgres driver words its errors that way).
   - `0/1` flag columns stay integers.
   - Row keys keep their camelCase on both drivers. If you SELECT an expression with a camelCase alias, write it as written in the SQL (`AS maxId`): the driver restores it from the SQL text.
7. Only touch the `wh.` prefix as the contract says (drop it in queries; the SQLite driver resolves unqualified names).
8. Port the tests that call your files directly (`db.prepare` in a test becomes `adb`).

## Gate before you open the PR
```
DB_SQL_LOG=/tmp/sql-<batch>.log npm test                       # all tests pass on SQLite
PG_TEST_URL=postgres://pif:pif@localhost/pif_test node scripts/dialect-check.js /tmp/sql-<batch>.log <your files>
node scripts/scan-db-calls.js | grep <your files>              # no sync calls left in them
```
(The local Postgres: `service postgresql start`; user `pif`, password `pif`, database `pif_test`.) A file with "no recorded SQL" is not reached by the tests: read its SQL by hand and write a small test for the query if you can.

Then remove your files from `test/fixtures/dialect-pending.json` **only if the dialect check passes for them**, add an `AGENT_NOTES.md` entry, and fill in the PR template (lane label). One merge at a time; the author merges when checks pass.

## Do not
- Do not leave a sync `db.prepare` in a file you claim to have ported.
- Do not add new SQLite-only syntax, a new dependency, or a paid service.
- Do not edit an applied migration file (`db/migrations/pg/*`); add a new one and mirror it in `lib/schema/`.
