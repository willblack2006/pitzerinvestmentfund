---
description: Persona and code-review sweep of PIF (cheap; see docs/persona-sweep.md)
argument-hint: "[persona or reviewer ids, default: all personas + numbers + security-perf]"
---
Run the PIF sweep in docs/persona-sweep.md for: $ARGUMENTS

Follow its "Run it" steps exactly: capture first (`npm run sweep:capture`), then the `pif-persona` / `pif-reviewer`
subagents, AT MOST 2 IN PARALLEL, each told only its id. Do not read the digests or findings yourself; run
`npm run sweep:report` and reply with its ranked list and a recommended fix order. Do not post issues or schedule
anything unless asked.
