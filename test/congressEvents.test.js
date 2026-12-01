// Congress trades into the events timeline (rebuild plan step 2.2). No network: the filings below
// have the shape houseDisclosures / senateDisclosures getRecentPtrs() return.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pif-congress-")), "c.db");
process.env.COLLECTORS = "off";
const congress = require("../lib/collectors/congress");
const altEvents = require("../lib/altEvents");

const houseFiling = {
  chamber: "House", name: "Hon. Jane Roe", district: "CA12", filingDate: "2026-07-02", docId: "20031234",
  url: "https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20031234.pdf",
  trades: [
    { ticker: "CCI", assetType: "stock", type: "Sale", tradeDate: "2026-06-30", notifiedDate: "2026-07-02", amount: "$1,001 - $15,000" },
    { ticker: "NVDA", assetType: "option", type: "Purchase", tradeDate: "2026-06-28", notifiedDate: "2026-07-01", amount: "$50,001 - $100,000" },
  ],
};
const senateFiling = {
  chamber: "Senate", name: "John Doe", filingDate: "2026-07-05", url: "https://efdsearch.senate.gov/search/view/ptr/abc-123/",
  trades: [{ ticker: "nvda", owner: "Spouse", assetName: "NVIDIA Corp", assetType: "stock", type: "Partial sale", tradeDate: "2026-06-20", amount: "Over $50,000,000" }],
};

test("amountLow reads the bottom of a disclosure range", () => {
  assert.equal(congress.amountLow("$1,001 - $15,000"), 1001);
  assert.equal(congress.amountLow("Over $50,000,000"), 50000000);
  assert.equal(congress.amountLow(""), null);
});

test("toEvents makes one internal congress event per trade", () => {
  const evs = congress.toEvents(houseFiling);
  assert.equal(evs.length, 2);
  assert.deepStrictEqual(evs.map((e) => e.source_id), ["House:20031234:0", "House:20031234:1"]);
  assert.equal(evs[0].direction, "sell");
  assert.equal(evs[0].amount, 1001);
  assert.equal(evs[0].license, "internal");
  assert.equal(evs[0].event_date, "2026-06-30");
  assert.equal(evs[0].title, "Hon. Jane Roe (House, CA12) sold CCI, $1,001 - $15,000");
  assert.match(evs[1].title, /bought NVDA options/);
  const [s] = congress.toEvents(senateFiling);
  assert.equal(s.ticker, "NVDA");
  assert.equal(s.source_id, "Senate:/search/view/ptr/abc-123:0");
  assert.equal(s.title, "John Doe (Senate) sold part of NVDA, Over $50,000,000 (spouse)");
});

test("collect keeps tracked names, is idempotent, and fails only when both chambers fail", async () => {
  const getChambers = async () => ({ filings: [houseFiling, senateFiling], errors: [] });
  const r = await congress.collect({ symbols: ["NVDA"], all: false, getChambers });
  assert.equal(r.rows, 2);
  await congress.collect({ symbols: ["NVDA"], all: false, getChambers });
  const evs = await altEvents.list({ ticker: "NVDA", kinds: ["congress"] });
  assert.equal(evs.length, 2);
  assert.equal((await altEvents.list({ ticker: "CCI" })).length, 0);
  const allRun = await congress.collect({ all: true, getChambers });
  assert.equal(allRun.rows, 3);
  const half = await congress.collect({ all: true, getChambers: async () => ({ filings: [houseFiling], errors: ["Senate: down"] }) });
  assert.match(half.message, /Senate: down/);
  await assert.rejects(congress.collect({ all: true, getChambers: async () => ({ filings: [], errors: ["House: x", "Senate: y"] }) }));
});
