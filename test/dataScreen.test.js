process.env.FINVIZ_MIN_INTERVAL_MS = process.env.FINVIZ_MIN_INTERVAL_MS || "5"; // tests: do not wait the real 5 s between Finviz calls
require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const csv = fs.readFileSync(path.join(__dirname, "fixtures/finviz-screen.csv"), "utf8");
const finviz = require("../lib/data/finviz");
const { screen, _reset } = require("../lib/data/screen");
const adb = require("../lib/db");

const ok = async () => ({ status: 200, ok: true, headers: { get: () => null }, text: async () => csv });

test("without a key and without a snapshot the screener says so", async () => {
  delete process.env.FINVIZ_API_TOKEN; _reset();
  const r = await screen({});
  assert.deepStrictEqual([r.rows.length, r.source, r.configured], [0, "none", false]);
});

test("with a key an unfiltered pull is stored; later failures fall back to the snapshot with filters applied locally", async () => {
  process.env.FINVIZ_API_TOKEN = "k"; finviz._resetThrottle(); _reset();
  const r = await screen({}, { fetchImpl: ok });
  assert.strictEqual(r.source, "finviz");
  assert.strictEqual(r.rows.length, 3);
  assert.strictEqual((await adb.many("SELECT symbol FROM screen_snapshot")).length, 3);
  finviz._resetThrottle(); _reset();
  const bad = async () => ({ status: 500, ok: false, headers: { get: () => null } });
  const fb = await screen({ sector: "Technology" }, { fetchImpl: bad });
  assert.deepStrictEqual([fb.source, fb.stale, fb.rows.map((x) => x.symbol).sort()], ["snapshot", true, ["AAPL", "DUOL"]]);
  assert.ok(!String(fb.error).includes("k="));
  delete process.env.FINVIZ_API_TOKEN;
  _reset();
  const nokey = await screen({ peMax: 20 });
  assert.deepStrictEqual(nokey.rows.map((x) => x.symbol), ["TST"]);
  assert.strictEqual(nokey.configured, false);
});

test("a second identical pull inside a minute reuses the first", async () => {
  process.env.FINVIZ_API_TOKEN = "k"; finviz._resetThrottle(); _reset();
  let calls = 0;
  const counting = async () => { calls++; return ok(); };
  await screen({ marketCap: "large" }, { fetchImpl: counting });
  const first = calls;   // one request per column slice
  assert.ok(first >= 1);
  await screen({ marketCap: "large" }, { fetchImpl: counting });
  assert.strictEqual(calls, first);
  delete process.env.FINVIZ_API_TOKEN;
});
