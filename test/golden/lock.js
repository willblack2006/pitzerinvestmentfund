// Prints the lock entries for the current cases: node test/golden/lock.js
// Copy new/changed ids into test/golden/golden.lock.json and fill in "reason".
const { loadCases } = require("./runner");
const out = {};
loadCases().forEach((c) => c.checks.forEach((k) => { out[k.id] = { expected: k.expected, reason: "" }; }));
console.log(JSON.stringify(out, null, 2));
