const { test } = require("node:test");
const assert = require("node:assert");
const { loadCases, runCase, validateCheck, within, actualValue } = require("./golden/runner");
const lock = require("./golden/golden.lock.json");

test("every golden case is complete, matches our code, and is recorded in the lock with a reason", () => {
  const cases = loadCases();
  const ids = new Set();
  for (const c of cases) {
    for (const k of c.checks) {
      assert.equal(validateCheck(k), null);
      assert.ok(!ids.has(k.id), `duplicate golden id ${k.id}`);
      ids.add(k.id);
      assert.ok(lock[k.id], `${k.id} is not in test/golden/golden.lock.json (run node test/golden/lock.js)`);
      assert.equal(lock[k.id].expected, k.expected, `${k.id}: expected value changed from the lock; update the lock with a reason`);
      assert.ok(String(lock[k.id].reason || "").trim(), `${k.id}: lock entry needs a reason`);
    }
    runCase(c).forEach((r) => assert.ok(r.ok, `${r.id}: our code gives ${r.actual}, the filing says ${r.expected} (${r.tolerance})`));
  }
  Object.keys(lock).forEach((id) => assert.ok(ids.has(id), `lock has ${id} but no case defines it`));
});

// Runner self-tests on a tiny synthetic companyfacts document (not a golden value: nothing here is a real company).
const synthetic = { entityName: "Synthetic Co", facts: { "us-gaap": { Revenues: { units: { USD: [
  { start: "2023-01-01", end: "2023-12-31", val: 1000, fy: 2023, fp: "FY", form: "10-K", filed: "2024-02-01", accn: "0000000000-24-000001" },
] } } } } };

test("runner reads a value off the shaped series, honours exact and relative tolerance, and reports a miss", () => {
  const tc = { cik: "0000000001", fixture: "x", checks: [
    { id: "s-exact", metric: "revenue", form: "10-K", end: "2023-12-31", expected: 1000, tolerance: "exact" },
    { id: "s-rel", metric: "revenue", form: "10-K", end: "2023-12-31", expected: 1004, tolerance: "rel:0.005" },
    { id: "s-miss", metric: "revenue", form: "10-K", end: "2023-12-31", expected: 1100, tolerance: "rel:0.005" },
    { id: "s-none", metric: "revenue", form: "10-K", end: "2022-12-31", expected: 1, tolerance: "exact" },
  ] };
  const r = runCase(tc, () => synthetic);
  assert.deepEqual(r.map((x) => x.ok), [true, true, false, false]);
});

test("within and validateCheck refuse sloppy input", () => {
  assert.throws(() => within(1, 1, "about"), /bad tolerance/);
  assert.match(validateCheck({ id: "a", metric: "revenue" }), /missing end, expected, tolerance, source, verifiedBy, verifiedOn/);
  assert.equal(actualValue({ revenue: [] }, { metric: "revenue", end: "2023-12-31" }), undefined);
});
