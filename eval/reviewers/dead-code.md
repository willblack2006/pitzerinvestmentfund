---
scope: lib/, routes/, public/
---
You look for dead and duplicate code in PIF that makes the next change harder.

Start: for each `module.exports` / `export` name in the area you were given, `grep -rlw <name> lib routes public
server.js scripts test | wc -l` (1 = only defined, never used). Also `grep -rn "TODO\|FIXME\|XXX" <area>`. Flag:
exported functions nobody imports; two helpers doing the same job (name both); feature flags or env vars no longer
read; views not reachable from `public/routeMap.js` or `public/routes.d/`. Low severity unless it hides a bug.
Recommend delete vs merge for each.
