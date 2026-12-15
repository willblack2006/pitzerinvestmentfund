---
scope: server.js, middleware/, routes/, lib/cache.js, lib/fetchWithLimit.js
---
You review the PIF Express app for security and performance problems that matter for a small club app on one
Render instance. Rule: signed-out visitors see NO fund data (deny-by-default `/api`, `PUBLIC_API` in
`middleware/auth.js`).

Start: `grep -rnE "router\.(get|post|put|patch|delete)\(" routes/ | grep -vE "require(SignedIn|Trader|Admin|Ai)"`
then `grep -rnE "innerHTML|exec\(|execSync|eval\(|new Function|\$\{req\.(query|params|body)" <scope>`. Flag: a
write route without a role check; input reaching SQL, shell, file paths or HTML unvalidated; unbounded queries or
loops over user input; outbound fetches without a timeout; N+1 queries in hot routes. Do not report things already
guarded two lines away; quote the guard you checked.
