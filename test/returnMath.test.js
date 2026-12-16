// PR 3 "return math": dividend sync from the ledger, paper split handling, total-return inputs,
// TWR beyond 2y, what-if/preview pricing, rebalance dividends, Sharpe spacing. Yahoo is stubbed
// before the modules load, so there is no network; the database is a temp file.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pif-ret-")), "r.db");
process.env.COLLECTORS = "off";

const adb = require("../lib/db");
const yahoo = require("../lib/sources/yahoo");

// ---- 1. dividend sync (C4) ----
test("syncDividends uses shares held on the ex-date and includes names sold since", async () => {
  yahoo.getDividendEvents = async () => [{ exDate: "2026-11-02", amount: 1 }];
  yahoo.getQuoteSummary = async () => ({});
  const D = require("../lib/dividends");
  await adb.run("DELETE FROM positions");
  await adb.run("DELETE FROM dividends");
  await adb.run("DELETE FROM transactions");
  // AAA: 10 sh on the ex-date, 90 more bought after, 100 today. BBB: 20 sh on the ex-date, sold after.
  await adb.run("INSERT INTO positions (symbol, shares) VALUES ('AAA', 100)");
  await adb.run("INSERT INTO transactions (date, type, symbol, shares, price, amount) VALUES ('2026-10-20', 'buy', 'BBB', 20, 50, 0)");
  await adb.run("INSERT INTO transactions (date, type, symbol, shares, price, amount) VALUES ('2026-11-10', 'buy', 'AAA', 90, 10, 0)");
  await adb.run("INSERT INTO transactions (date, type, symbol, shares, price, amount) VALUES ('2026-11-12', 'sell', 'BBB', 20, 55, 0)");
  const r = await D.syncDividends("2026-12-01");
  const rows = await adb.many("SELECT symbol, shares, amount FROM dividends ORDER BY symbol");
  assert.deepEqual(rows.map((x) => ({ ...x })), [{ symbol: "AAA", shares: 10, amount: 10 }, { symbol: "BBB", shares: 20, amount: 20 }]);
  assert.equal(r.added, 2);
  // Re-running adds nothing (ON CONFLICT dedupe + logged set).
  assert.equal((await D.syncDividends("2026-12-01")).added, 0);
});

test("sharesOnExDate: trades on the ex-date itself don't earn the dividend", () => {
  const { sharesOnExDate } = require("../lib/dividends");
  assert.equal(sharesOnExDate({ current: 50, trades: [{ date: "2026-11-02", type: "buy", shares: 50 }], exDate: "2026-11-02" }), 0);
  assert.equal(sharesOnExDate({ current: 0, trades: [{ date: "2026-11-02", type: "sell", shares: 30 }], exDate: "2026-11-02" }), 30);
  assert.equal(sharesOnExDate({ current: 0, trades: [{ date: "2026-11-01", type: "sell", shares: 30 }], exDate: "2026-11-02" }), 0);
});
