# Cutover: SQLite on the Render disk to Postgres

Nothing here changes the live app until step 5. Steps 1 to 4 are safe to do ahead of time, and step 6 is the way back.

1. **Deploy the code first.** With `DB_DRIVER` unset the app still runs on SQLite, so merging the Phase 1 PRs changes nothing for members.
2. **Create the database** (Render dashboard > New > PostgreSQL). Same region as the web service, the $6 plan, name `pif-db`. Open it and copy the **Internal Database URL**.
3. **Give the web service the URL, without switching.** Web service > Environment: add `DATABASE_URL` = the internal URL. Leave `DB_DRIVER` unset. Raise the disk to 5 GB if it has not been raised (Disk settings).
4. **Copy and check** (web service > Shell):
   ```
   node scripts/pg-copy.js --reset --db /data/pif.db --wh /data/warehouse.db
   node scripts/pg-verify.js --db /data/pif.db --wh /data/warehouse.db
   ```
   The copy applies the migrations itself. `pg-verify` must print `OK: N tables match`. Re-run both as often as needed; `--reset` empties the target tables first. Members keep writing to SQLite meanwhile, so the last run is the one that counts.
5. **Switch.** Pick a quiet moment (evening). Run the copy and verify once more, then set `DB_DRIVER=postgres` in the environment and save (Render redeploys). Check `/healthz`, sign in, open Positions and the Feed.
6. **Roll back** by deleting `DB_DRIVER` (or setting it to `sqlite`). The SQLite files are untouched by the copy, but anything members wrote after the switch exists only in Postgres, so decide quickly.

Keep the SQLite files for at least two weeks after the switch. The old disk can be shrunk later.
