const test = require("node:test");
const assert = require("node:assert");

test("a decline written without a minus sign matches a negative tool value, a rise does not", () => {
  const { unbackedNumbers } = require("../lib/agents/verify");
  assert.deepStrictEqual(unbackedNumbers("The fund is down 0.6% and NVDA fell 4.2%.", [{ month: -0.6, nvda: -4.2 }]), []);
  assert.deepStrictEqual(unbackedNumbers("NVDA is up 4.2%.", [{ nvda: -4.2 }]), ["4.2%"]);
});
