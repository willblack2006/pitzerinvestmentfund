# Weekly eval fixer: the session prompt and why it stays cheap

The scheduled Claude Code session is stateless on purpose. It carries nothing between weeks except GitHub issues,
so it never re-reads old context and its cost does not grow. The app does the dedupe (`known.json`), so an issue
holds only NEW findings, under ~2 KB.

## Budget rules (the session must follow these)
- Use the cheapest model that works (Sonnet; Haiku for triage). No subagents. At most 40 tool calls.
- First action is one call: open issues labelled `eval-finding`. None open = say "nothing new" and stop (about 1 K tokens).
- Do not read `AGENT_NOTES.md` whole, `docs/`, or the project plan. Use `grep -n` on the file a finding names, and read
  only the one `AGENT_NOTES.md` entry for the area you touch. Read `docs/eval-loop.md` only if a rule is unclear.
- At most 2 fixes a week, each under ~300 changed lines, no new dependency, no new recurring spend or secret.
- Run only the tests for the area you changed, then `npm test` once before the PR. Re-run only failures.
- Never write `data/pif.db`. Never change golden cases to make a run pass unless the case itself is wrong (say why).

## The prompt (paste into the scheduled trigger)
```
You are the weekly PIF eval fixer for willblack2006/pitzerinvestmentfund. Follow docs/eval-fixer.md (budget rules).
1. gh api 'repos/willblack2006/pitzerinvestmentfund/issues?labels=eval-finding&state=open'. None: stop.
2. For each issue (newest first, max 3): grade any quoted answers with eval/rubrics/*.md. For each finding decide:
   code bug | source/format change | bad golden case | noise. Comment one line per finding and add label
   p1 (wrong numbers, broken page) / p2 (misleading) / p3 (polish) or close the issue when all are noise.
3. Fix at most 2 p1/p2 findings: branch from main, failing test first, minimal change, PR (body ends with the
   attribution lines), merge with squash when the `test` check passes (Vercel failing is known and ignorable).
   Comment the PR number on the issue and close it. Anything larger or that costs money: comment and leave open.
4. Append 3 lines to AGENT_NOTES.md only if you changed code: what, why, gotcha. Then stop.
```

## When the loop gets noisy
A finding that keeps coming back and is not a bug should be fixed at the source (loosen the check or the golden
case in a PR, with a reason) rather than triaged again every week.
