# Finding format (personas and reviewers)

Write ONE file, `.sweep/findings/<your id>.json`: a JSON array, at most 8 items, best first. Nothing else.

```json
[{ "severity": "high|medium|low", "title": "short, specific, no numbers that change run to run",
   "where": "#/route or file:line", "detail": "what a person sees or what goes wrong, 1-3 sentences, quote the digest/code",
   "fix": "smallest change that fixes it, 1 sentence", "effort": "s|m|l" }]
```

- high: wrong numbers, a broken or unusable page, fund data shown signed out, a security hole.
- medium: misleading, confusing enough to stop a person, an accessibility blocker.
- low: polish.
- Keep titles stable: "Holdings table scrolls sideways at 390 px", not "Holdings is 512px wide". The title (numbers
  blanked) is the dedupe key across runs.
- Report only what the digest or the code shows. No guesses, no praise, no general advice. Offline data sources
  (no quotes, news, filings on the test server) are not findings.
