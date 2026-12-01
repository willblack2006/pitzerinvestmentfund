# Build rules for the Pitzer data rebuild

Every agent (Claude accounts, Codex) works under these rules. `CLAUDE.md` and `AGENTS.md` point here.
The plan lives in the "PIF Pitzer-only data rebuild: build plan" doc; this file is the short version agents follow.

## Before you start a task
1. Read the issue (goal, acceptance criteria, files you may touch, test to add, dependency).
2. Read `docs/build/OWNERSHIP.md` / `ownership.json` for the current phase, and the latest entries in `AGENT_NOTES.md`.
3. Claim the issue: add your `claimed:<agent>` label and remove `ready`. Never start an issue another agent has claimed.
4. Branch from the latest `main`: `<agent>/<issue-number>-<slug>` (`claude-1`, `claude-2`, `codex`), e.g. `codex/41-port-routes-batch-2`.

## While you work
- Edit only files your lane owns, or files the issue lists. Shared files (`server.js`, `db.js`, `lib/scheduler.js`, `public/routes.d/index.js`, CSS import lists, migrations) belong to Lane A. If you need a change there, add a single registry line or ask the coordinator.
- Keep a PR to one issue and under about 600 changed lines (tests and fixtures excluded).
- Merge `main` into your branch at the start of every session and before pushing.
- Tests never need the network: use recorded fixtures in `test/fixtures/`. Re-run only failing tests while fixing; run the full `npm test` once before opening the PR.
- Never commit `.env*`, anything under `data/`, or secrets. Don't print their values.
- Every number a feature stores or shows carries `source`, `as_of` and `license` (`internal` or `redistributable`). Agents quote only tool results.

## Opening the PR
- Fill in `.github/pull_request_template.md` completely, including the handoff note, and add the same entry to `AGENT_NOTES.md`.
- Add the lane label (`lane:A|B|C`). The ownership check in CI uses it.
- The PR closes exactly one issue.

## Usage cap or timeout mid-task
Push the branch, open a **draft** PR with the handoff note filled in (what is done, what isn't, next step), set the issue back to `ready` with the `wip` label. Another agent continues from the draft.

## Review and merge
- No agent reviews its own work. Claude PRs get an Opus review plus a Codex review; Codex PRs get an Opus review plus the data review.
- Reviewers see the diff, the issue and the golden data, not the author's reasoning. Findings are PR comments; the author fixes them.
- Will merges, one PR at a time, in the order the phase's contract PR lists. After each merge, open branches merge `main` before pushing again.

## Model choice
Opus for contracts, the Postgres driver, copy/cutover scripts, code review and phase gates. Sonnet for bulk coding against a merged contract and for the data review. Haiku for fixtures, log triage and other mechanical work. Prefer a codemod script over model edits for repetitive changes.
