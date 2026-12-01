# SQLite call-site scan and codemod dry-run (issue #61)

Generated 2026-12-01 on main at 8ba486e by `node scripts/scan-db-calls.js` and `scripts/codemod-db-calls.js`. Re-run both before each Phase 1 batch: other threads keep adding calls.

## Scan
```
867 db calls in 121 files

By shape:
   290  chained-get
   269  chained-all
   191  chained-run
    40  other-db-prepare
    38  prepared-const
    31  exec
     7  transaction
     1  pragma

Busiest files:
    35  lib/agents/memory.js
    32  lib/thirteenFLive.js
    28  routes/auth.js
    25  lib/thesis/store.js
    24  routes/pitches.js
    23  lib/portfolio.js
    23  routes/chat.js
    23  routes/portfolio.js
    22  lib/agents/handoffs.js
    21  lib/securityMaster.js
    21  routes/watchlists.js
    20  lib/agents/askThreads.js
    19  routes/agentEngine.js
    18  lib/agents/engine.js
    17  lib/feed/follows.js
    17  routes/agents.js
    17  routes/members.js
    15  lib/feed/query.js
    14  lib/feed/comments.js
    14  lib/paperSeason.js
    14  routes/cockpit.js
    12  lib/agents/runs.js
    12  lib/feed/share.js
    11  lib/collectors/index.js
    11  lib/feed/agents.js
```

## Codemod dry-run over every file
- Rewritten automatically: **827** calls (get -> adb.one, all -> adb.many, run -> adb.run, exec -> adb.exec).
- Needs a human: **42** (db.transaction, db.pragma, prepared statements kept in a variable).
- "Check" notes: **158** single-identifier arguments wrapped in an array; if the variable is already an array, remove the extra brackets.
- Every converted file parses (checked with `await adb` treated as `adb`); 95 of 121 do not parse as written only because the enclosing functions are not async yet.

## What the codemod does not do (the real Phase 1 work)
1. Make each enclosing function `async` and `await` or return its result in every caller, up the chain, including route handlers, scheduler jobs and sync helpers used in array callbacks (forEach/map with db calls become for...of or Promise.all with `// adb-ok`).
2. Add `const adb = require("<path>/lib/db")` to each file and remove the `require("../db")` once nothing else uses it.
3. Replace `db.transaction(fn)` (7 sites) with `adb.tx(async (t) => ...)`, awaiting only adb/t inside.
4. Prepared statements kept in variables (about 38) become plain adb calls (or a tiny helper), and `db.pragma` / `db.exec` of DDL moves into migration files.
5. SQLite-only SQL for Postgres: INSERT OR REPLACE / INSERT OR IGNORE, AUTOINCREMENT, `datetime(now)`, `strftime`, GLOB, boolean 0/1 columns, `@name` params (the Postgres driver will translate), `lastInsertRowid` (use RETURNING id).

## Files that need a human
- lib/agents/evalAgents.js:167 prepared statement kept in a variable or used another way
- lib/agents/index.js:61 prepared statement kept in a variable or used another way
- lib/agents/teams.js:88 prepared statement kept in a variable or used another way
- lib/cache.js:14 prepared statement kept in a variable or used another way
- lib/cache.js:15 prepared statement kept in a variable or used another way
- lib/collectors/index.js:74 prepared statement kept in a variable or used another way
- lib/collectors/index.js:75 prepared statement kept in a variable or used another way
- lib/collectors/index.js:76 prepared statement kept in a variable or used another way
- lib/collectors/index.js:77 prepared statement kept in a variable or used another way
- lib/collectors/yahooEstimates.js:58 prepared statement kept in a variable or used another way
- lib/db/index.js:2 prepared statement kept in a variable or used another way
- lib/db/index.js:18 prepared statement kept in a variable or used another way
- lib/dividends.js:73 prepared statement kept in a variable or used another way
- lib/migrations/schwab20261109.js:60 db.pragma(...)
- lib/migrations/schwab20261109.js:67 prepared statement kept in a variable or used another way
- lib/migrations/schwab20261109.js:81 db.transaction(...)
- lib/notify.js:42 prepared statement kept in a variable or used another way
- lib/notify.js:43 prepared statement kept in a variable or used another way
- lib/pitchReview.js:20 prepared statement kept in a variable or used another way
- lib/portfolio.js:69 db.transaction(...)
- lib/portfolio.js:91 db.transaction(...)
- lib/portfolio.js:214 prepared statement kept in a variable or used another way
- lib/prefs.js:128 prepared statement kept in a variable or used another way
- lib/prefs.js:130 prepared statement kept in a variable or used another way
- lib/scheduler.js:59 prepared statement kept in a variable or used another way
- lib/schema/platform.js:209 prepared statement kept in a variable or used another way
- lib/securityMaster.js:261 prepared statement kept in a variable or used another way
- lib/settings.js:20 prepared statement kept in a variable or used another way
- lib/settings.js:25 db.transaction(...)
- lib/signals.js:99 prepared statement kept in a variable or used another way
- lib/signals.js:100 prepared statement kept in a variable or used another way
- lib/thirteenFLive.js:42 db.transaction(...)
- lib/thirteenFLive.js:45 prepared statement kept in a variable or used another way
- lib/thirteenFLive.js:47 prepared statement kept in a variable or used another way
- lib/thirteenFLive.js:55 prepared statement kept in a variable or used another way
- lib/thirteenFLive.js:121 db.transaction(...)
- lib/thirteenFLive.js:128 prepared statement kept in a variable or used another way
- lib/warehouse.js:8 prepared statement kept in a variable or used another way
- lib/warehouse.js:60 prepared statement kept in a variable or used another way
- routes/members.js:65 db.transaction(...)
- routes/positions.js:19 prepared statement kept in a variable or used another way
- scripts/codemod-db-calls.js:68 prepared statement kept in a variable or used another way

## Suggested batches
Port in lanes by directory (about 15 files per PR): routes/ (auth, members, positions, portfolio first), lib/agents/*, lib/feed/*, lib/thesis/* + lib/collectors/*, then the rest. After each batch: `npm test` on both drivers, and the dbLint test must pass.
