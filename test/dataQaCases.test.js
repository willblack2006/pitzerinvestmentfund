require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const adb = require("../lib/db");
const runs = require("../lib/agents/runs");
const s = require("../lib/agents/workflows/scheduled");
const sec = require("../lib/sources/sec"), yahoo = require("../lib/sources/yahoo");

// Data QA is code only, so its golden cases are fixtures for SEC and Yahoo with the mismatches each must (or must not) report.
const facts = (o = {}) => ({ longTermDebt: [{ end: "2026-09-30", val: 1000 }], shortTermDebt: [{ val: 0 }], cash: [{ val: 500 }], sharesOutstanding: [{ val: 100 }],
  operatingCashFlow: [{ form: "10-K", end: "2026-06-30", val: 900 }], capex: [{ form: "10-K", end: "2026-06-30", val: 100 }], ...o });
const yq = (o = {}) => ({ financialData: { totalDebt: { raw: 1000 }, totalCash: { raw: 500 }, freeCashflow: { raw: 800 }, ...(o.fd || {}) }, defaultKeyStatistics: { sharesOutstanding: { raw: 100 }, ...(o.ks || {}) } });
const CASES = [
  ["everything agrees: no mismatches", () => facts(), () => yq(), []],
  ["differences inside the 15% tolerance are ignored", () => facts(), () => yq({ fd: { totalCash: { raw: 560 } } }), []],
  ["cash, shares and free cash flow outside tolerance are each listed", () => facts(), () => yq({ fd: { totalCash: { raw: 800 }, freeCashflow: { raw: 400 } }, ks: { sharesOutstanding: { raw: 130 } } }), ["cash", "shares", "fcf"]],
  ["a field missing on either side is skipped, not reported", () => facts({ cash: [] }), () => yq({ fd: { totalDebt: { raw: null } } }), []],
  ["a failing source skips the holding without failing the run", () => { throw new Error("SEC down"); }, () => yq(), []],
];

test.before(async () => {
  await require("../lib/db/bootstrap").bootstrap();
  await adb.run("DELETE FROM positions");
  await adb.run("INSERT INTO positions (symbol, shares, lastPrice, avgCost, totalCost, marketValue) VALUES ('QAQA', 1, 10, 10, 10, 10)");
  await require("../lib/settings").setSettings({ aiMonthlyCapUsd: 100, aiMemberDailyUsd: 100 });
});

for (const [name, secFacts, yahooQs, fields] of CASES) {
  test(`data check case: ${name}`, async () => {
    const orig = [sec.getCompanyFacts, yahoo.getQuoteSummary];
    sec.getCompanyFacts = async () => secFacts();
    yahoo.getQuoteSummary = async () => yahooQs();
    try {
      const r = await runs.run({ workflow: "data_qa" }, (ctx) => s.dataQa({}, ctx));
      assert.deepStrictEqual(r.output.mismatches.map((m) => m.field), fields);
      assert.ok(r.costUsd === 0, "no model call");
    } finally { [sec.getCompanyFacts, yahoo.getQuoteSummary] = orig; }
  });
}
