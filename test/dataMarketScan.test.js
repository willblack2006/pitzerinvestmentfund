process.env.FINVIZ_MIN_INTERVAL_MS = process.env.FINVIZ_MIN_INTERVAL_MS || "5"; // tests: do not wait the real 5 s between Finviz calls
require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const adb = require("../lib/db");

test("market scan: holdings and watchlist moves from the stored pull, biggest first, with failing checks", async () => {
  await require("../lib/db/bootstrap").bootstrap();
  await adb.run("DELETE FROM positions");
  await adb.run("DELETE FROM watchlist");
  await adb.run("INSERT INTO positions (symbol, shares, lastPrice, avgCost, totalCost, marketValue) VALUES ('AAA', 1, 10, 10, 10, 10), ('BBB', 1, 10, 10, 10, 10)");
  await adb.run("INSERT INTO watchlist (symbol) VALUES ('CCC'), ('ZZZ')");
  const as_of = new Date().toISOString();
  await require("../lib/data/screen").saveSnapshot([
    { symbol: "AAA", name: "Aaa Inc", sector: "Technology", price: 10, changePct: 1.2, marketCap: 5e9, source: "finviz", as_of, license: "internal" },
    { symbol: "BBB", name: "Bbb Inc", sector: "Energy", price: 20, changePct: -4.25, marketCap: 9e9, source: "finviz", as_of, license: "internal" },
    { symbol: "CCC", name: "Ccc Inc", sector: "Energy", price: 30, changePct: 7, marketCap: 3e9, source: "finviz", as_of, license: "internal" },
    { symbol: "DDD", name: "Ddd Inc", sector: "Energy", price: 5, changePct: -1, marketCap: 1e9, source: "finviz", as_of, license: "internal" },
  ]);
  await require("../lib/data/validate").validate();
  const s = await require("../lib/data/marketScan").scan();
  assert.deepStrictEqual(s.names.map((n) => n.symbol), ["CCC", "BBB", "AAA"]);     // biggest absolute move first
  assert.strictEqual(s.names[1].move, "down 4.3%");
  assert.strictEqual(s.names[0].owned, false);
  assert.deepStrictEqual(s.notInUniverse, ["ZZZ"]);
  assert.deepStrictEqual([s.breadth.up, s.breadth.down], [2, 2]);
  assert.ok(s.dataChecks && Array.isArray(s.dataChecks.failing));
});

test("the scan is scheduled once per weekday after the Finviz pull", async () => {
  const agents = require("../lib/agents/workflows");
  const s = require("../lib/agents/workflows/scheduled");
  const early = new Date("2026-12-03T15:00:00Z"), late = new Date("2026-12-03T22:30:00Z"), weekend = new Date("2026-12-05T23:00:00Z");
  const scans = async () => (await adb.many("SELECT dedupeKey FROM agent_events WHERE type = 'MARKET_SCAN'")).length;
  await s.scheduledEvents(agents, { now: early, earnings: [] });
  assert.strictEqual(await scans(), 0);
  await s.scheduledEvents(agents, { now: late, earnings: [] });
  await s.scheduledEvents(agents, { now: late, earnings: [] });
  assert.strictEqual(await scans(), 1);
  await s.scheduledEvents(agents, { now: weekend, earnings: [] });
  assert.strictEqual(await scans(), 1);
});
