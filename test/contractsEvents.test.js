// Federal contracts into the events timeline (rebuild plan step 2.5). No network: transactions
// have the shape usaspending.getRecentContracts() returns, and name matching is stubbed.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pif-contracts-")), "k.db");
process.env.COLLECTORS = "off";
const contracts = require("../lib/collectors/contracts");
const altEvents = require("../lib/altEvents");

const tx = (o) => ({ awardId: "W58RGZ-26-C-0001", recipient: "LOCKHEED MARTIN CORP", amount: 12_345_678, date: "2026-10-03", agency: "Department of Defense", description: "F-35 SUSTAINMENT SUPPORT", url: "https://www.usaspending.gov/award/x", ...o });

test("toEvent formats amount and description and drops small or negative actions", () => {
  const e = contracts.toEvent("LMT", tx());
  assert.equal(e.title, "$12.3M Department of Defense contract: F-35 sustainment support");
  assert.equal(e.source_id, "W58RGZ-26-C-0001:2026-10-03:12345678");
  assert.equal(e.kind, "contract");
  assert.equal(contracts.toEvent("LMT", tx({ amount: 900_000 })), null);
  assert.equal(contracts.toEvent("LMT", tx({ amount: -5e6 })), null);
  assert.equal(contracts.money(2.5e9), "$2.5B");
  assert.ok(contracts.shortDesc("x ".repeat(100)).endsWith("..."));
});

test("collect drops recipients that resolve to another ticker and keeps unresolved subsidiaries", async () => {
  const match = (name) => ({ ticker: /hospitality/i.test(name) ? "APLE" : /^apple inc/i.test(name) ? "AAPL" : null });
  const lookup = async () => [
    tx({ awardId: "A1", recipient: "APPLE INC." }),
    tx({ awardId: "A2", recipient: "APPLE HOSPITALITY REIT" }),
    tx({ awardId: "A3", recipient: "APPLE OPERATIONS EUROPE" }),
  ];
  const r = await contracts.collect({ symbols: ["AAPL"], lookup, match });
  assert.equal(r.rows, 2);
  const evs = await altEvents.list({ ticker: "AAPL", kinds: ["contract"] });
  assert.deepStrictEqual(evs.map((e) => e.payload?.awardId ?? JSON.parse(e.payload_json || "{}").awardId).sort(), ["A1", "A3"]);
  await assert.rejects(contracts.collect({ symbols: ["AAPL"], lookup: async () => { throw new Error("500"); }, match }));
});
