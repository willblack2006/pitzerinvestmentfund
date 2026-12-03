// Security master and name matching (rebuild plan step 1.3).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pif-secmaster-")), "s.db");
process.env.COLLECTORS = "off";
process.env.SECMASTER_ALLOW_SMALL = "1";
const adb = require("../lib/db");
const sm = require("../lib/securityMaster");

const SEC = { fields: ["cik", "name", "ticker", "exchange"], data: [
  [320193, "Apple Inc.", "AAPL", "Nasdaq"],
  [1652044, "Alphabet Inc.", "GOOGL", "Nasdaq"],
  [1652044, "Alphabet Inc.", "GOOG", "Nasdaq"],
  [936468, "LOCKHEED MARTIN CORP", "LMT", "NYSE"],
  [1403161, "VISA INC.", "V", "NYSE"],
  [1045810, "NVIDIA CORP", "NVDA", "Nasdaq"],
  [93410, "CHEVRON CORP", "CVX", "NYSE"],
  [1067983, "BERKSHIRE HATHAWAY INC", "BRK-B", "NYSE"],
  [101829, "RTX Corp", "RTX", "NYSE"],
  [1018724, "AMAZON COM INC", "AMZN", "Nasdaq"],
] };
const NASDAQ = `Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares
AAPL|Apple Inc. - Common Stock|Q|N|N|100|N|N
QQQ|Invesco QQQ Trust, Series 1|G|N|N|100|Y|N
ZZZT|Test Issue Co|Q|Y|N|100|N|N
File Creation Time: 1127202618:01|||||||`;
const OTHER = `ACT Symbol|Security Name|Exchange|CIK Symbol|ETF|Round Lot Size|Test Issue|NASDAQ Symbol
SPY|SPDR S&P 500 ETF Trust|P|SPY|Y|100|N|SPY
BRK.B|Berkshire Hathaway Inc. Class B|N|BRK.B|N|100|N|BRK=B
File Creation Time: 1127202618:01|||||||`;

test("normalize strips legal suffixes, share classes and punctuation", () => {
  assert.equal(sm.normalize("Alphabet Inc. - Class A"), "ALPHABET");
  assert.equal(sm.normalize("APPLE INC COM"), "APPLE");
  assert.equal(sm.normalize("The Walt Disney Company"), "WALT DISNEY");
  assert.equal(sm.normalize("AT&T Inc."), "AT AND T");
  assert.equal(sm.normalize("Lockheed Martin Corporation"), "LOCKHEED MARTIN");
});

test("parsers read the SEC and Nasdaq Trader layouts and skip test issues", () => {
  const sec = sm.parseSecExchange(SEC);
  assert.deepStrictEqual(sec[0], { ticker: "AAPL", cik: "0000320193", name: "Apple Inc.", exchange: "Nasdaq" });
  const nq = sm.parseNasdaqTrader(NASDAQ, { exchange: "Nasdaq" });
  assert.deepStrictEqual(nq.map((r) => r.ticker), ["AAPL", "QQQ"]);
  assert.equal(nq[1].isEtf, true);
  const other = sm.parseNasdaqTrader(OTHER);
  assert.deepStrictEqual(other.map((r) => [r.ticker, r.exchange]), [["SPY", "NYSE Arca"], ["BRK-B", "NYSE"]]);
  assert.throws(() => sm.parseSecExchange({ fields: ["x"], data: [] }), /layout/);
});

test("load merges both lists; ETFs flagged; Nasdaq-only rows have no CIK", async () => {
  const n = await sm.load({ sec: sm.parseSecExchange(SEC), nasdaq: [...sm.parseNasdaqTrader(NASDAQ, { exchange: "Nasdaq" }), ...sm.parseNasdaqTrader(OTHER)] });
  assert.equal(n, 12);
  const spy = await adb.one("SELECT * FROM securities WHERE ticker = 'SPY'");
  assert.equal(spy.is_etf, 1); assert.equal(spy.cik, null);
  assert.equal((await adb.one("SELECT cik FROM securities WHERE ticker = 'BRK-B'")).cik, "0001067983");
});

test("match: exact names, ticker hints, share classes, fuzzy and the review queue", async () => {
  assert.equal((await sm.match("APPLE INC COM", { source: "13F" })).ticker, "AAPL");
  const goog = await sm.match("Alphabet Inc. - Class A");
  assert.equal(goog.cik, "0001652044"); assert.equal(goog.method, "exact");
  assert.equal((await sm.match("Alphabet Class C", { ticker: "GOOG" })).ticker, "GOOG"); // hint agrees with the name
  assert.equal((await sm.match("Lockheed Martin Corporation")).ticker, "LMT");
  // A wrong hint doesn't override the name
  assert.equal((await sm.match("Chevron Corporation", { ticker: "AAPL" })).ticker, "CVX");
  // Close but not sure -> queued with candidates, no ticker
  const q = await sm.match("Lockheed Martn Aeronautics", { source: "USAspending" });
  assert.equal(q.ticker, null); assert.equal(q.status, "pending");
  assert.equal(q.candidates[0].ticker, "LMT");
  // Seen again: same row, counter goes up
  await sm.match("LOCKHEED MARTN AERONAUTICS");
  const pend = await sm.queue();
  assert.equal(pend.length, 1); assert.equal(pend[0].seen, 2);
  assert.equal((await sm.match("", {})).ticker, null);
});

test("review: confirm is reused, reject sticks, reopen puts it back", async () => {
  const { id: mid } = await adb.one("INSERT INTO members (name, pinHash) VALUES ('Rev', 'x') RETURNING id");
  const [a] = await sm.queue();
  await sm.confirm(a.id, "LMT", mid);
  const again = await sm.match("Lockheed Martn Aeronautics");
  assert.equal(again.ticker, "LMT"); assert.equal(again.status, "confirmed");
  await assert.rejects(sm.confirm(a.id, "NOPE", mid), /isn't in the security list/);
  const b = await sm.match("Some Private Defense Partners LLC");
  assert.equal(b.status, "pending");
  await sm.reject(b.aliasId, mid);
  assert.equal((await sm.match("Some Private Defense Partners LLC")).status, "rejected");
  await sm.reopen(b.aliasId);
  assert.equal((await sm.queue()).length, 1);
  const c = await sm.counts();
  assert.equal(c.confirmed, 1); assert.equal(c.pending, 1); assert.ok(c.auto >= 4); assert.equal(c.securities, 12);
});

test("search finds by ticker or name", async () => {
  assert.equal((await sm.search("nvda"))[0].ticker, "NVDA");
  assert.equal((await sm.search("amazon"))[0].ticker, "AMZN");
  assert.deepStrictEqual(await sm.search(""), []);
});

test("collector: SEC alone is enough when Nasdaq Trader fails", async () => {
  const { collect } = require("../lib/collectors/securityMaster");
  const r = await collect({ fetchSec: async () => SEC, fetchText: async () => { throw new Error("down"); } });
  assert.equal(r.rows, 10);
  assert.match(r.message, /skipped/);
});
