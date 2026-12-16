process.env.FINVIZ_MIN_INTERVAL_MS = process.env.FINVIZ_MIN_INTERVAL_MS || "5"; // tests: do not wait the real 5 s between Finviz calls
require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const adb = require("../lib/db");
const finviz = require("../lib/data/finviz");
const universe = require("../lib/data/universe");

test.before(async () => { await require("../lib/db/bootstrap").bootstrap(); await require("../lib/data/screen").snapshotRows(); });

// A fake export with 600 stocks (the pull refuses fewer than 500, so a broken response can't wipe the stored universe).
const header = "Ticker,Company,Sector,Market Cap,P/E,Price,Change,Volume";
const csv = (n, bump = 0) => [header, ...Array.from({ length: n }, (_, i) => `S${i},Company ${i},Technology,${1e9 + i},${10 + (i % 5)},${20 + i + bump},${((i % 7) - 3) / 10}%,${1000 + i}`)].join("\n");
const ok = (text) => async () => ({ status: 200, ok: true, headers: { get: () => null }, text: async () => text });

test("a pull stores the whole universe and one history row per stock for the day", async () => {
  process.env.FINVIZ_API_TOKEN = "k"; finviz._resetThrottle();
  const r = await universe.pullUniverse({ now: new Date("2026-12-02T22:00:00Z"), fetchImpl: ok(csv(600)) }); // a Wednesday
  assert.strictEqual(r.rows, 600);
  assert.strictEqual((await adb.one("SELECT COUNT(*) AS n FROM screen_snapshot")).n, 600);
  assert.strictEqual((await adb.one("SELECT COUNT(*) AS n FROM screen_history WHERE day = '2026-12-02'")).n, 600);
  const h = await universe.history("s5");
  assert.deepStrictEqual(h.map((x) => x.day), ["2026-12-02"]);
});

test("pulling the same day again replaces the rows instead of adding", async () => {
  finviz._resetThrottle();
  await universe.pullUniverse({ now: new Date("2026-12-02T23:00:00Z"), fetchImpl: ok(csv(600, 1)) });
  assert.strictEqual((await adb.one("SELECT COUNT(*) AS n FROM screen_history WHERE day = '2026-12-02'")).n, 600);
  assert.strictEqual((await universe.history("S0"))[0].price, 21);
});

test("a short response is refused and leaves the stored universe alone", async () => {
  finviz._resetThrottle();
  await assert.rejects(universe.pullUniverse({ now: new Date("2026-12-03T22:00:00Z"), fetchImpl: ok(csv(10)) }), /only 10 rows/);
  assert.strictEqual((await adb.one("SELECT COUNT(*) AS n FROM screen_snapshot")).n, 600);
});

test("weekends store no history; the scheduler pulls once per weekday after the close and only with a key", async () => {
  finviz._resetThrottle();
  await universe.pullUniverse({ now: new Date("2026-12-05T22:00:00Z"), fetchImpl: ok(csv(600)) }); // Saturday
  assert.strictEqual((await adb.one("SELECT COUNT(*) AS n FROM screen_history WHERE day = '2026-12-05'")).n, 0);
  assert.strictEqual(await universe.maybePull({ now: new Date("2026-12-04T12:00:00Z"), fetchImpl: ok(csv(600)) }), null); // before the close
  finviz._resetThrottle();
  const first = await universe.maybePull({ now: new Date("2026-12-04T22:00:00Z"), fetchImpl: ok(csv(600)) });
  assert.strictEqual(first.rows, 600);
  assert.strictEqual(await universe.maybePull({ now: new Date("2026-12-04T23:00:00Z"), fetchImpl: ok(csv(600)) }), null); // already today
  delete process.env.FINVIZ_API_TOKEN;
  assert.strictEqual(await universe.maybePull({ now: new Date("2026-12-07T22:00:00Z"), fetchImpl: ok(csv(600)) }), null); // no key
});

test("history older than 400 days is pruned", async () => {
  await adb.run("INSERT INTO screen_history (day, symbol, price) VALUES ('2025-01-01', 'OLD', 1)");
  await universe.prune(new Date("2026-12-04T00:00:00Z"));
  assert.strictEqual((await adb.one("SELECT COUNT(*) AS n FROM screen_history WHERE symbol = 'OLD'")).n, 0);
});
