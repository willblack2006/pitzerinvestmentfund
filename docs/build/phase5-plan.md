# Plan for the rest of the build (written 2026-12-04)

Where things stand: Phases 0 to 4 are merged to main. The app still runs on SQLite until the cutover, and the Finviz parts wait for the key. This plan covers Phase 5 (agents) and everything needed to go live. Cheap models first: every agent step defaults to the cheap tier, and a feature moves to a more expensive model only when its eval says it must.

Most of the agent platform already exists (`lib/agents/`: run log, tiers, `verify.js` quote and number checks, budget caps, proposals queue, `agent_versions`, golden-case runner in `lib/agents/evalAgents.js`). Phase 5 closes the gaps against the practices we agreed on.

| Practice | Today | Gap | PR |
|---|---|---|---|
| Per-run limits (steps, tokens, spend) | step and output-token limits; monthly and per-member caps | no per-run spend cap | 5a |
| Schema-validated outputs | strict JSON schema sent to the model | the reply is not validated locally, so a bad reply passes through | 5a |
| Prompt and model versioning tied to traces | `agent_versions` for specs | runs don't record which prompt, schema, spec version or model produced them | 5a |
| "Not enough data" answers | none | a shared contract so an agent can say what is missing instead of guessing | 5b |
| Inline citations | quote and number verification | every claim carries a source id that the UI renders next to it, and unbacked claims are flagged | 5b |
| Eval loop and model-switch gate | 2 case files, `lib/llm` routes with a pass bar | few cases; routes not used by agent runs; no scheduled eval | 5c |
| Cost against budget | monthly bar on the agents page | no per-run cost against the run cap; no route and eval page | 5d |
| Human approval for side effects | proposals queue | audit that every new agent writes only through it | 5e |

## The point of the build, and the revised order (2026-12-04)
Every stock researchable from one Postgres, with Finviz Elite as the market-data backbone (screener, ticker pages, market views), validated data, and cheap AI on top. The agent work (5a to 5e) serves that; it is not the goal. So the Finviz core comes before 5c to 5e:

- **2b-1 (built):** daily universe pull after the US close (`lib/data/universe.js`, job `universe:pull`), whole universe stored as the snapshot (earlier, only the first 100 to 500 rows were saved: fixed), one compact row per stock per trading day in `screen_history` (kept 400 days).
- **2b-2 (built):** a "Market data" strip on every ticker page from the stored Finviz fields, with 90 days of history available from `/api/data/ticker/:symbol`.
- **2b-3 (needs the key to verify):** Finviz's insider-trade, news and quote exports. Built against the documented format and checked on the first real pull.
- **2b-4:** sector heat map and "movers over time" from `screen_history`; saved screener views.
- Database size: tile and a nightly check on Data health, warning at 70% of the plan's storage (`DB_CAP_GB`, default 5).

### Rough growth per data source (estimates, to be replaced by the real numbers on Data health after two weeks)
| Source | Rows | Size | Notes |
|---|---|---|---|
| Screener snapshot (`cache.screen_snapshot`) | about 8,000 | 10 to 12 MB, flat | overwritten each pull |
| Daily history (`cache.screen_history`) | about 8,000 a day | about 0.8 MB a day, 200 to 220 MB steady | pruned at 400 days |
| SEC events (`facts.events`) | holdings and watchlist only | under 5 MB a year | all companies: about 250 MB a year |
| 13F positions (`facts.thirteenf_*`) | tracked funds only | about 5 MB a year | 1,000 funds would be about 500 MB a year, not planned |
| Series (`facts.alt_series`: macro, FINRA short volume) | macro small; all symbols daily | macro under 5 MB; short volume about 140 MB a year | short volume for all symbols only if we turn it on |
| Agent runs and traces (`app.agent_runs`) | 20 to 50 runs a day | 0.1 to 0.4 GB a year | biggest app-side grower; plan: shrink step logs after 90 days |
| API and news cache | expiring | 50 to 100 MB steady | capped by expiry |
| Members, positions, notes, feed | small | under 20 MB | |

Expected: about 0.5 GB after year one, worst case 1.5 GB a year. At 5 GB the 70% warning (3.5 GB) is more than two years away unless short volume and all-company SEC events are both turned on.

## PRs, in order

1. **5a Run guard rails and traces.** `RunCap` (steps, output tokens, USD per run, defaults from settings, per-agent override) checked in `turn()`; a local validator for the schema subset we use, retry once with the error, then fail the run; `agent_runs` gains `agentVersion`, `promptHash`, `schemaHash`, `model` (migration 0011 plus `lib/schema/`), shown in the run trace. Needs Will: nothing.
2. **5b Honest answers and citations.** A shared `status: answered | insufficient` plus `missing[]` fragment added to the ask, flash and thesis-check schemas; `verify.js` downgrades an answer with unbacked numbers to `insufficient`; the UI renders `[n]` source chips and an "I don't have enough data" state. Golden cases for each. Needs Will: nothing.
3. **5c Eval loop and the model-switch gate.** At least 5 golden cases for each of ask, flash, thesis check, data QA and weekly memo. `scripts/eval-route.js <feature> <provider:model>` replays the cases on a candidate through `lib/llm` and records the result with `evalRoute`. `runs.js` resolves its model through `llm.routes.resolve(workflow, tier)`, with cost accounting for non-OpenAI models. CI runs the cases offline (scripted replies). A weekly live eval job runs with its own small spend cap. Needs Will: `ANTHROPIC_API_KEY` and prices in `LLM_PRICES_JSON` only if he wants to try Claude models; the OpenAI tiers work without.
4. **5d Cost and route views.** Per-run cost against the run cap and the monthly budget in the trace; an admin "Model routes" panel (route, last eval, pass rate, demote button). Needs Will: nothing.
5. **5e Market scan agent.** Daily, cheap tier, over the screener universe and the nightly data checks: movers in holdings and watchlists with citations, and a feed item when a data check fails. Writes nothing but feed items and proposals. Needs the Finviz key to be useful. Needs Will: the key (below).
6. **Go-live work (after 5e, mostly Will).**
   - Render cutover to Postgres (`docs/build/cutover.md`), then two weeks of watching `Data health`.
   - `FINVIZ_API_TOKEN` in Render, then a first-pull check of the adapter against the real export.
   - Raise Postgres to the $19 plan when the database passes about 150 MB or 5 connections are busy.
   - P1-16: remove the SQLite path two weeks after cutover with no rollback.
   - Golden data for AAPL, NVDA, GOOGL, META and two holdings (needs someone with SEC access).

## What needs Will
1. Render cutover to Postgres (about 10 minutes, steps in `docs/build/cutover.md`).
2. `FINVIZ_API_TOKEN` in Render.
3. Delete the stray branch `claude/phase3-validate` on GitHub.
4. Optional: `ANTHROPIC_API_KEY` and `LLM_PRICES_JSON` to try Claude models behind the eval gate.

## Spend rules
Default per-run cap $1 (setting `aiRunCapUsd`, 0 turns it off; lower it per agent once the evals show typical cost). The monthly cap stays at the existing setting. The weekly live eval is capped at $2 a run. Nothing here adds a paid service.
