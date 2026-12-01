# Ownership for the current phase

The machine-readable version is `docs/build/ownership.json`; CI runs `scripts/check-ownership.js` on every PR.
A PR may edit: files its lane owns, `always` files, and any file its issue lists (put them in the PR body under "Files outside my lane").
**Shared files are Lane A only** (or listed in the issue).

## Phase 1 (Postgres port)
Batches, order and gate: `docs/build/phase1-contract.md`.

| Lane | Agent | Owns | Batches |
| --- | --- | --- | --- |
| A | Claude account 1 (coordinator) | `lib/db/**`, `db/migrations/**` and `lib/schema/**` (shared), test harness (`test/tmpdb.js`, `test/helpers.js`, `test/db*.test.js`), core helpers (`lib/cache.js`, `settings`, `prefs`, `notify`, `events`, `backup`, `memberAlerts`, `tripwires`, `pitchReview`, `learnProgress`), `lib/sources/**`, `middleware/**`, startup (`server.js`, `db.js`, `seed.js`, `lib/scheduler.js`), CI | P1-00 to P1-03, P1-13 to P1-16, P1-18 |
| B | Claude account 2 | `lib/agents/**`, `lib/feed/**`, `lib/platform/**`, `lib/metrics/**`, `lib/thesis/**`, `lib/collectors/**`, `lib/altEvents/**`, `lib/securityMaster.js`, `lib/warehouse.js`, the fund modules (`thirteenFLive`, `portfolio`, `paperSeason`, `dividends`, `today`, `signals`), copy/verify scripts | P1-17, P1-08 to P1-12 |
| C | Codex | `routes/**`, `codex-output/**` | P1-04 to P1-07 |

Every batch adds `await` at the callers of anything it makes async. When a caller sits in another lane's file, the edit is `async`/`await` only, and the PR body lists the file under "Files outside my lane".
A schema change edits both `lib/schema/*.js` and a new `db/migrations/pg/NNNN_*.sql`. Both are shared, so lane A makes it or the issue lists the files.

**While only claude-1 is available**, it works through every lane in this order:
P1-00, 01, 02, 03, 17, 04, 05, 06, 07, 08, 09, 10, 11, 12, 13, 14, 15, 16, 18.
Each PR gets the label of the lane that owns the batch, so the ownership check still applies.

Update `ownership.json` and this table in each phase's contract PR.
