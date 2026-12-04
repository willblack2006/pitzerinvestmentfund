const test = require("node:test");
const assert = require("node:assert/strict");
const { answerStatus } = require("../lib/agents/answerStatus");

test("answered: every claim sourced, no unbacked numbers", () => {
  assert.deepEqual(answerStatus({ claims: [{ sourced: true }, { sourced: true }], unbackedNumbers: [] }), { status: "answered", missing: [] });
});
test("partial: an unread source or an unbacked number", () => {
  const a = answerStatus({ claims: [{ sourced: true }, { sourced: false }] });
  assert.equal(a.status, "partial");
  assert.match(a.missing[0], /1 source was named but never read/);
  const b = answerStatus({ claims: [{ sourced: true }], unbackedNumbers: ["3x", "$5"] });
  assert.equal(b.status, "partial");
  assert.match(b.missing[0], /3x, \$5/);
});
test("insufficient: no claim cites a source the run read", () => {
  assert.equal(answerStatus({ claims: [] }).status, "insufficient");
  assert.equal(answerStatus({ claims: [{ sourced: false }] }).status, "insufficient");
  assert.equal(answerStatus().status, "insufficient");
});
