// FINRA weekly ATS volume, FINRA short interest and SEC fails-to-deliver into alt_series
// (rebuild plan step 2.6). No network: records follow FINRA's dataset fields and the SEC file layout.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pif-short-"));
process.env.DB_PATH = path.join(dir, "s.db");
process.env.COLLECTORS = "off";
const otc = require("../lib/collectors/finraOtc");
const ftd = require("../lib/collectors/secFtd");
const warehouse = require("../lib/warehouse");
const { unzipEntry } = require("../lib/sources/houseDisclosures");

test("atsRows and shortInterestRows map FINRA records and skip unknown summary types", () => {
  const rows = otc.atsRows([
    { issueSymbolIdentifier: "acme", weekStartDate: "2026-11-02", summaryTypeCode: "ATS_W_SMBL", totalWeeklyShareQuantity: 120000, totalWeeklyTradeCount: 900 },
    { issueSymbolIdentifier: "ACME", weekStartDate: "2026-11-02", summaryTypeCode: "OTC_W_SMBL", totalWeeklyShareQuantity: "80000", totalWeeklyTradeCount: null },
    { issueSymbolIdentifier: "ACME", weekStartDate: "2026-11-02", summaryTypeCode: "ATS_W_SMBL_FIRM", totalWeeklyShareQuantity: 5 },
  ]);
  assert.deepStrictEqual(rows.map((r) => [r.entity, r.metric, r.value]), [["ACME", "ats_shares", 120000], ["ACME", "ats_trades", 900], ["ACME", "otc_shares", 80000]]);
  const si = otc.shortInterestRows([{ symbolCode: "ACME", settlementDate: "2026-11-14", currentShortPositionQuantity: 1500000, averageDailyVolumeQuantity: 300000, daysToCoverQuantity: 5 }]);
  assert.deepStrictEqual(si.map((r) => r.metric), ["short_interest", "si_avg_volume", "days_to_cover"]);
});

test("collectAts pages, filters by tracked symbols and stores the series", async () => {
  const bodies = [];
  const query = async (dataset, body) => {
    bodies.push(body);
    if (body.offset > 0) return [];
    return Array.from({ length: 5000 }, (_, i) => ({ issueSymbolIdentifier: "ACME", weekStartDate: `2026-10-${String((i % 4) * 7 + 5).padStart(2, "0")}`, summaryTypeCode: "ATS_W_SMBL", totalWeeklyShareQuantity: 1000 + i % 4, totalWeeklyTradeCount: 10 }));
  };
  const r = await otc.collectAts({ symbols: ["ACME"], all: false, now: new Date("2026-11-20T00:00:00Z"), query });
  assert.equal(bodies.length, 2); // a full page asks for the next one
  assert.deepStrictEqual(bodies[0].domainFilters, [{ fieldName: "issueSymbolIdentifier", values: ["ACME"] }]);
  assert.equal(bodies[0].dateRangeFilters[0].startDate, "2026-09-25");
  assert.ok(r.rows > 0);
  assert.equal(r.asOf, "2026-10-26");
  assert.deepStrictEqual((await warehouse.getSeries({ source: otc.OTC, entity: "ACME", metric: "ats_shares" })).map((x) => x.value), [1000, 1001, 1002, 1003]);
  await assert.rejects(otc.collectAts({ symbols: ["ACME"], all: false, query: async () => [{ foo: 1 }] }), /unexpected shape/);
});

test("recentPeriods lists half-months that should be posted, newest first", () => {
  const p = ftd.recentPeriods(new Date("2026-11-27T00:00:00Z"), 3);
  assert.deepStrictEqual(p.map((x) => x.key), ["202611a", "202610b", "202610a"]);
  assert.equal(p[0].start, "2026-11-01");
  assert.equal(p[1].start, "2026-10-16");
});

const FTD = "SETTLEMENT DATE|CUSIP|SYMBOL|QUANTITY (FAILS)|DESCRIPTION|PRICE\n20261103|000000001|ACME|12500|ACME CORP|10.25\n20261103|000000002|ZZZ|99|ZZZ INC|1.00\nTrailer record count 2\n";

test("parseFtd keeps tracked symbols and skips trailer lines; unzipEntry(null) reads the only file", () => {
  const rows = ftd.parseFtd(FTD, new Set(["ACME"]));
  assert.deepStrictEqual(rows.map((r) => [r.entity, r.metric, r.date, r.value]), [["ACME", "ftd_shares", "2026-11-03", 12500], ["ACME", "ftd_price", "2026-11-03", 10.25]]);
  assert.throws(() => ftd.parseFtd("A|B\n1|2"), /unexpected header/);
  // a one-entry stored (method 0) zip
  const name = Buffer.from("cnsfails202611a.txt"), data = Buffer.from(FTD);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt32LE(data.length, 20); central.writeUInt16LE(name.length, 28);
  const cdOffset = 30 + name.length + data.length;
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(cdOffset, 16);
  const zip = Buffer.concat([local, name, data, central, name, eocd]);
  assert.equal(unzipEntry(zip, null).toString(), FTD);
  assert.ok(zlib); // inflate path is covered by the House disclosure tests
});

test("collect reads each posted file once and waits for unposted ones", async () => {
  const asked = [];
  const fetchText = async (key) => { asked.push(key); return key === "202611a" ? null : FTD; };
  const now = new Date("2026-11-27T00:00:00Z");
  const r1 = await ftd.collect({ now, fetchText, all: false, symbols: ["ACME"] });
  assert.equal(asked.length, 6);
  assert.match(r1.message, /5 files read, 1 not posted yet/);
  assert.equal(r1.asOf, "2026-11-03");
  await ftd.collect({ now, fetchText, all: false, symbols: ["ACME"] });
  assert.deepStrictEqual(asked.slice(6), ["202611a"]); // only the unposted one is asked again
});
