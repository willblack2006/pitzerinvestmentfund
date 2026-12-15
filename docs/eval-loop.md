# Test, evaluate, fix: the PIF eval loop

Three layers. Each one is cheaper and more frequent than the next.

| Layer | Runs | Costs | What it catches |
|---|---|---|---|
| 1. Offline suite | every PR and push to main (GitHub Actions) | nothing | regressions: `npm test` (~530 tests, agent golden cases with scripted model replies), browser smoke test (`test/smoke.e2e.js`, every route at 390 and 1280 px), the Postgres suite |
| 2. Live checks | admin button on Data health, or weekly with `EVALS_WEEKLY=1` (Render) | model spend capped at `EVALS_MAX_USD` (default $1 a run); Finviz/FINRA checks are free | things only the real model or the real sources show: plain-English screener golden set, "Why is it cheap?", the agent golden cases live, Finviz column names, FINRA field names |
| 3. Evaluate and fix | a weekly Claude Code session (scheduled trigger), opt-in | Claude plan usage, no API dollars | grades the live answers against `eval/rubrics/`, turns findings into GitHub issues, fixes the top one or two in small PRs |

## Layer 2: live checks (`lib/evalLive.js`)

Runs inside the server process, so it never opens a second writer on `data/pif.db`. The agent golden cases patch
`fetch`, so they run in a child (`scripts/eval-agents.js --json-out`) on a throwaway copy of the database; the
server saves their results.

- `finviz`: `finviz.probe()`; any export that fails to parse is high, screener columns we don't read are low.
- `finra`: last posted Reg SHO short-volume file, plus one `weeklySummary` and one `consolidatedShortInterest`
  query for AAPL; a missing expected field name is high.
- `screen_nl`: `test/fixtures/screen-nl-golden.json` through the real cheap tier; passes at 90%.
- `why_cheap`: tickers in `eval/why-cheap.json` (workflow `eval_why_cheap`, so cost is logged), scored on a valid
  verdict, every check covered, at most 3 of 8 checks without data, at most 1 number not found in the evidence.
- `agents`: `eval/agents/*.json`, live; results also land in `agent_eval_results` (Agents > Stats).

Reports: `<data dir>/eval/live-*.json` (last 30). Admin API: `GET /api/admin/evals`, `GET /api/admin/evals/:id`
(`latest` works), `GET /api/admin/evals/:id.md` (findings as Markdown, high first), `POST /api/admin/evals/run`
(`{ only: [...], maxUsd }`, cap at most $5). With `EVAL_GITHUB_TOKEN` and `EVAL_GITHUB_REPO` set, the weekly run
opens one issue labelled `eval-finding` holding only new high or medium findings (none new: no issue).

## Layer 3: the weekly evaluate-and-fix session

Stateless and capped; the prompt and budget rules are in `docs/eval-fixer.md`. The app dedupes findings
(`known.json`), opens one small issue per run with only NEW high/medium findings, and the session starts by reading
that issue list. No issue means it stops after one call. It keeps no memory between weeks beyond GitHub issues.

Rules that still apply: never write `data/pif.db` from a script while the server runs; never add recurring spend
without Will; a golden case is only changed when the case itself was wrong, and the PR says why.

## Growing the golden sets

- A wrong answer seen in the app becomes a case: `npm run eval:agents -- --record <runId>` gives a skeleton.
- A screener phrase that mapped badly goes into `test/fixtures/screen-nl-golden.json`.
- A ticker that why-cheap got wrong goes into `eval/why-cheap.json` (with `notVerdict` and a note if the verdict
  was clearly wrong).
