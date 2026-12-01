# Golden data

Hand-verified numbers the app must keep reproducing. Each case compares a value our code computes to a value
a person read off the company's own SEC filing, with the filing link beside it.

## How a case works
`test/golden/cases/<TICKER>.json`:
```json
{
  "ticker": "AAPL",
  "fixture": "test/fixtures/sec/AAPL-companyfacts.json",
  "cik": "0000320193",
  "checks": [
    { "id": "AAPL-rev-fy2024", "metric": "revenue", "form": "10-K", "end": "2024-09-28",
      "expected": 391035000000, "tolerance": "exact",
      "source": "https://www.sec.gov/Archives/edgar/data/320193/.../aapl-20240928.htm",
      "verifiedBy": "name", "verifiedOn": "2026-12-01", "note": "Total net sales, income statement p. 28" }
  ]
}
```
- `fixture`: the recorded SEC companyfacts response (save it from `https://data.sec.gov/api/xbrl/companyfacts/CIK##########.json`). Tests never touch the network.
- `metric`: a field of `shapeCompanyFacts()` output (`revenue`, `netIncome`, `totalAssets`, `sharesOutstanding`, ...).
- `tolerance`: `"exact"` for dates, counts, share numbers and statement lines; `"rel:0.005"` (0.5%) for derived ratios.
- `source`, `verifiedBy`, `verifiedOn` are required. A value nobody checked against the filing does not belong here.

## Changing a value
`golden.lock.json` records every check's expected value and why. If you change a case's `expected`, the test fails until
the same id in the lock has the new value and a `reason`. That makes a change show up in review with its explanation.
Run `node test/golden/lock.js` to print lock entries for new/changed checks, then fill in `reason`.

## Cases to add first (need access to the filings)
2 current Pitzer holdings, NVDA (10-for-1 split, June 2024), AAPL (September fiscal year), GOOGL (dual share classes), META (ticker change from FB).
