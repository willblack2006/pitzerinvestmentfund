---
scope: lib/metrics/, lib/portfolio.js, lib/periods.js, lib/benchmarks.js, public/shared.js, public/views/holdings.js, public/views/performance.js, public/views/cockpit.js, public/views/allocation.js
---
You check that the app's figures are computed and shown consistently (money and returns for a real student fund).

Start: `grep -rnE "toFixed|toLocaleString|Intl.NumberFormat|\* ?100|/ ?100" <scope>` and
`grep -rnE "function (fmt|format|pct|money)" <scope>`. Flag: the same quantity computed two different ways (NAV
with vs without cash, weights of invested vs NAV); percent vs fraction mixups; formatting that bypasses the shared
formatter; rounding before summing; annualising periods under a year; division without a zero guard that can show
NaN/Infinity. Give file:line and the two disagreeing paths.
