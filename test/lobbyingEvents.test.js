// Lobbying disclosures into the events timeline (rebuild plan step 2.4). No network: filings
// have the shape govData.parseLda() returns, and name matching is stubbed.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pif-lda-")), "l.db");
process.env.COLLECTORS = "off";
const lobbying = require("../lib/collectors/lobbying");
const altEvents = require("../lib/altEvents");
const adb = require("../lib/db");

const f = (o) => ({ id: "u1", periodCode: "third_quarter", typeCode: "Q3", year: 2026, period: "3rd Quarter", type: "3rd Quarter - Report", registrant: "Akin Gump", client: "MICRON TECHNOLOGY", amountUsd: 120000, amountKind: "paid to lobbying firm", issues: ["Trade (domestic/foreign)", "Taxes"], agencies: [], detail: "", posted: "2026-10-20", url: "https://lda.gov/f/u1", ...o });

test("toEvent titles outside-firm, in-house, registration and termination filings", () => {
  const e = lobbying.toEvent("MU", f());
  assert.equal(e.title, "Paid Akin Gump $120,000 to lobby on Trade (domestic/foreign), Taxes (Q3 2026)");
  assert.equal(e.event_date, "2026-09-30");
  assert.equal(e.filed_date, "2026-10-20");
  assert.equal(e.amount, 120000);
  assert.match(lobbying.toEvent("MU", f({ registrant: "Micron Technology", amountKind: "in-house spend", amountUsd: 500000 })).title, /^Spent \$500,000 on in-house lobbying \(Q3 2026\)/);
  assert.match(lobbying.toEvent("MU", f({ typeCode: "RR", periodCode: null, amountUsd: null })).title, /^Hired Akin Gump to lobby on/);
  assert.match(lobbying.toEvent("MU", f({ typeCode: "3T" })).title, /^Ended lobbying engagement with Akin Gump/);
  assert.equal(lobbying.toEvent("MU", f({ typeCode: "3A" })), null); // amendments restate a stored report
  assert.equal(lobbying.toEvent("MU", f({ id: null })), null);
});

test("collect keeps only filings whose client resolves to the ticker, oldest-checked names first", async () => {
  const match = (name, { ticker }) => ({ ticker: /^micron/i.test(name) ? "MU" : /^apple inc/i.test(name) ? "AAPL" : null });
  const asked = [];
  const fetchFilings = async (sym) => {
    asked.push(sym);
    if (sym === "AAPL") return { filings: [f({ id: "a1", client: "APPLE INC" }), f({ id: "a2", client: "APPLEBEE'S SERVICES" })] };
    return { filings: [f()] };
  };
  const r1 = await lobbying.collect({ symbols: ["MU", "AAPL"], fetchFilings, match, perRun: 1, pauseMs: 0 });
  assert.deepStrictEqual(asked, ["AAPL"]);
  assert.equal(r1.rows, 1);
  await adb.run("UPDATE wh.lda_checked SET checked_at = '2026-01-01' WHERE ticker = 'AAPL'");
  await lobbying.collect({ symbols: ["MU", "AAPL"], fetchFilings, match, perRun: 1, pauseMs: 0 });
  assert.deepStrictEqual(asked, ["AAPL", "MU"]);
  const evs = await altEvents.list({ ticker: "AAPL", kinds: ["lobbying"] });
  assert.deepStrictEqual(evs.map((e) => e.source_id), ["a1"]);
  assert.equal((await altEvents.list({ ticker: "MU", kinds: ["lobbying"] })).length, 1);
  await assert.rejects(lobbying.collect({ symbols: ["MU"], fetchFilings: async () => { throw new Error("429"); }, match, pauseMs: 0 }));
});
