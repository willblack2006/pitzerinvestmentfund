# Persona and code-review sweep

On demand, never scheduled. A handful of cheap agents play test users of PIF (or review one slice of the code) and
each returns at most 8 findings. Findings use the live-check fingerprint (`lib/evalLive.js`), so a sweep can feed the
same `eval-finding` issues the weekly fixer reads (`docs/eval-fixer.md`).

## Why it is built this way (cost)
Browser agents that take screenshots each step (browser-use, UXAgent, Explorbot) cost tens of thousands of tokens per
persona and need a separate API key. Here the browsing is a free script, and the model only reads text:

1. `npm run sweep:capture` (free, ~3-4 min): boots the server on a throwaway database (never `data/pif.db`), opens
   each persona's routes in Chromium at its width, colour scheme and sign-in state, and writes
   `.sweep/digests/<persona>.md`: h1, load time, visible text (first 900 chars), page/console errors, suspicious values
   (NaN, undefined, $0.00), sideways overflow, loading indicators that never finish, signed-out `/api` 200s,
   accessibility violations from **axe-core** (WCAG 2.2 AA, scoped to the view), and for `keyboard: true` the first 14
   Tab stops. About 1-2.5 K tokens per persona.
2. One `pif-persona` agent per persona (Haiku, Read/Write only, max 5 tool calls) reads its prompt
   (`eval/personas/<id>.md`), its digest and `eval/sweep/FINDINGS.md`, and writes `.sweep/findings/<id>.json`.
3. Optional `pif-reviewer` agents (Sonnet, max 25 tool calls, grep-first, scoped) for code lenses in
   `eval/reviewers/`: `copy`, `numbers`, `security-perf`, `dead-code`.
4. `npm run sweep:report` (free) merges, dedupes against `eval/sweep/backlog.json` (committed, so later sweeps only
   flag what is new or came back), ranks (severity, then how many sources hit the same place, then cheaper fixes first)
   and writes `.sweep/report.md`. `-- --issue` posts the NEW high/medium ones as one `eval-finding` issue (needs
   `EVAL_GITHUB_TOKEN` and `EVAL_GITHUB_REPO`); `-- --dry` leaves the backlog alone.

Rough cost of a full sweep: 6 Haiku personas x ~6 K tokens + 2 Sonnet reviewers x ~40 K = well under a dollar of
plan usage. No new recurring cost, no API key.

## Run it
In Claude Code: `/sweep` (all personas plus `numbers` and `security-perf`), or `/sweep first-timer skeptic copy`.
By hand:
```bash
npm run sweep:capture                 # or: npm run sweep:capture -- first-timer skeptic
# then, in Claude Code, at most 2 at a time:
#   pif-persona: "persona first-timer"      pif-reviewer: "reviewer numbers"
npm run sweep:report
```
After fixing something, set its backlog entry to `"status": "fixed"` (or `"wontfix"` with a reason in the PR) in the
same PR. A fixed finding that comes back is reported as new.

## Adding a persona or reviewer
Copy one file in `eval/personas/` (front matter: `width`, `height`, `role` = signed-out | member | admin, `scheme`,
`keyboard`, `routes`) or `eval/reviewers/` (`scope`). Keep the body under ~250 words and specific about what to
judge. Ideas not yet added: treasurer reconciling to the Schwab statement, a pitch author on deadline night, a
returning member after the summer, an admin onboarding a new class.

## Limits
- The test server is offline: quotes, news, filings and model answers are empty or errors. Live-data quality is the
  job of the live checks (`docs/eval-loop.md`), not this sweep.
- Agents only see the first 900 characters of each page's text; long tables are judged by the flags.
- Signed-out leaks are also enforced by `test/authMatrix.test.js`; the persona is a second look at what renders.
