# Ownership for the current phase

The machine-readable version is `docs/build/ownership.json`; CI runs `scripts/check-ownership.js` on every PR.
A PR may edit: files its lane owns, `always` files, and any file its issue lists (put them in the PR body under "Files outside my lane").
**Shared files are Lane A only** (or listed in the issue).

## Phase 0 (groundwork)
| Lane | Agent | Owns |
| --- | --- | --- |
| A | Claude account 1 (coordinator) | `lib/db/**` (async facade), ownership check, CI and `.github/**`, `docs/build/**` |
| B | Claude account 2 | `test/golden/**`, `test/fixtures/**`, golden-data runner |
| C | Codex | `codex-output/**`; Phase 1 will assign it route and lib port batches |

Until the other agents exist, lane A also does their Phase 0 work: golden runner (`test/golden/**`), call-site scan, and the pure `shapeCompanyFacts` in `lib/sources/sec.js`.

Update `ownership.json` and this table in each phase's contract PR.
