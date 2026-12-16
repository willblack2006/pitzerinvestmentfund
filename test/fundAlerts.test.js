process.env.FINVIZ_MIN_INTERVAL_MS = process.env.FINVIZ_MIN_INTERVAL_MS || "5"; // tests: do not wait the real 5 s between Finviz calls
require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const adb = require("../lib/db");

test("fund alerts: big moves and new events on tracked names, one notification, each item once", async () => {
  await require("../lib/db/bootstrap").bootstrap();
  if (adb.driver !== "postgres") { await require("../lib/warehouse").attach(); for (const ddl of require("../lib/altEvents").DDL) await adb.exec(ddl); }
  const m = (await adb.one("INSERT INTO members (name, role, pinHash, passwordHash) VALUES ('Al', 'Analyst', '', 'x') RETURNING id")).id;
  await adb.run("DELETE FROM positions"); await adb.run("DELETE FROM watchlist");
  await adb.run("INSERT INTO positions (symbol, shares, lastPrice, avgCost, totalCost, marketValue) VALUES ('AAA', 1, 10, 10, 10, 10), ('BBB', 1, 10, 10, 10, 10)");
  await adb.run("INSERT INTO watchlist (symbol) VALUES ('CCC'), ('DDD')");
  const now = new Date(), as_of = now.toISOString(), today = now.toISOString().slice(0, 10);
  const snap = (symbol, changePct, extra = {}) => ({ symbol, name: symbol, price: 10, changePct, marketCap: 5e9, source: "finviz", as_of, license: "internal", ...extra });
  await require("../lib/data/screen").saveSnapshot([
    snap("AAA", -6),                                    // held, over 5%
    snap("BBB", 3),                                     // held, under 5%, normal volume
    snap("CCC", 6),                                     // watchlist, under 8%
    snap("DDD", 9),                                     // watchlist, over 8%
    snap("EEE", 12),                                    // not tracked
  ]);
  const ev = (id, ticker, kind, amount) => adb.run(`INSERT INTO ${adb.driver === "postgres" ? "events" : "alt_events"} (source, source_id, ticker, kind, title, amount, filed_date, as_of, license) VALUES ('sec', ?, ?, ?, ?, ?, ?, ?, 'internal')`, [id, ticker, kind, `${kind} on ${ticker}`, amount, today, as_of]);
  await ev("1", "BBB", "material", null);
  await ev("2", "BBB", "insider", 1000);                // too small
  await ev("3", "BBB", "insider", 900000);              // big enough
  const fa = require("../lib/fundAlerts");
  const lines = await fa.run({ now });
  assert.deepStrictEqual(lines.map((l) => l.split(" ")[0].replace(":", "")).sort(), ["AAA", "BBB", "BBB", "DDD"]);
  const inbox = await adb.many("SELECT type, title, body FROM notifications WHERE memberId = ?", [m]);
  assert.strictEqual(inbox.length, 1);
  assert.strictEqual(inbox[0].type, "fundAlert");
  assert.deepStrictEqual(await fa.run({ now }), [], "nothing is alerted twice");
});
