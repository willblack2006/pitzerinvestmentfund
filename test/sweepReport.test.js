const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readFindings, merge, markdown } = require("../scripts/sweep-report");

function dirWith(files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "sweep-"));
  for (const [n, v] of Object.entries(files)) fs.writeFileSync(path.join(d, n), typeof v === "string" ? v : JSON.stringify(v));
  return d;
}

test("sweep report: validates input, dedupes, ranks by severity then shared location then effort", () => {
  const d = dirWith({
    "first-timer.json": [
      { severity: "low", title: "Glossary link is small", where: "#/learn", effort: "s" },
      { severity: "medium", title: "NAV is not explained", where: "#/", effort: "s" },
      { severity: "medium", title: "NAV is not explained", where: "#/", effort: "s" },
      { title: "no severity" },
    ],
    "skeptic.json": [{ severity: "medium", title: "Cash missing from weights", where: "#/", effort: "l" }, { severity: "high", title: "Totals disagree by 12 dollars", where: "#/performance", effort: "m" }],
    "broken.json": "{not json",
  });
  const { out, bad } = readFindings(d);
  assert.strictEqual(out.length, 5);
  assert.strictEqual(bad.length, 2);
  const backlog = {};
  const ranked = merge(out, backlog, "2026-12-15T00:00:00Z");
  assert.deepStrictEqual(ranked.map((f) => f.title), ["Totals disagree by 12 dollars", "NAV is not explained", "Cash missing from weights", "Glossary link is small"]);
  assert.ok(ranked.every((f) => f.isNew));
  assert.strictEqual(Object.keys(backlog).length, 4);
  assert.match(markdown(ranked), /1\. \*\*\[high\] Totals disagree/);

  // Second run: same findings are no longer new; numbers in a title don't change its identity; wontfix is dropped.
  const fpNav = ranked[1].fp;
  backlog[fpNav].status = "wontfix";
  const again = merge(readFindings(dirWith({ "skeptic.json": [{ severity: "high", title: "Totals disagree by 40 dollars", where: "#/performance" }], "first-timer.json": [{ severity: "medium", title: "NAV is not explained", where: "#/" }] })).out, backlog);
  assert.strictEqual(again.length, 1);
  assert.strictEqual(again[0].isNew, false);
});
