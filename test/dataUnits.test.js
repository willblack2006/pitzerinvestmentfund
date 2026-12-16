process.env.FINVIZ_MIN_INTERVAL_MS = process.env.FINVIZ_MIN_INTERVAL_MS || "5"; // tests: do not wait the real 5 s between Finviz calls
// Units: market cap (dollars) and average volume (shares) survive restarts; inflated rows are repaired once.
const test = require("node:test");
const assert = require("node:assert");
const { startServer } = require("./helpers");
const finviz = require("../lib/data/finviz");

test("capToDollars scales only unsuffixed values, whatever their size", () => {
  assert.equal(finviz.capToDollars(9.97, "9.97"), 9.97e6);
  assert.equal(finviz.capToDollars(5119251.46, "5119251.46"), 5119251.46e6);
  assert.equal(finviz.capToDollars(15e6, "15000000"), 15e12, "no 'under $10M' guess: unsuffixed means millions");
  assert.equal(finviz.capToDollars(9.97e6, "9.97M"), 9.97e6, "suffix means already dollars");
  assert.equal(finviz.capToDollars(3e12, "3T"), 3e12);
  assert.equal(finviz.capToDollars(null, ""), null);
});

test("normalize: market cap in millions, average volume in thousands, suffixes left alone", () => {
  const rows = finviz.normalize('"No.","Ticker","Market Cap","Average Volume","Volume"\n"1","BENF","9.97","25.5","60000"\n"2","SUF","9.97M","1.2M","5"\n');
  assert.equal(rows[0].marketCap, 9.97e6);
  assert.equal(rows[0].avgVolume, 25500);
  assert.equal(rows[0].volume, 60000);
  assert.equal(rows[1].marketCap, 9.97e6);
  assert.equal(rows[1].avgVolume, 1.2e6);
});

const sqlite = process.env.DB_DRIVER !== "postgres";
test("a $9.97M company survives restarts; inflated rows are repaired once; mega caps untouched", { skip: !sqlite && "SQLite boot steps" }, async () => {
  let s = await startServer({ shareDb: true });
  const dir = s.dir;
  try {
    const put = (day, sym, price, cap) => s.dbRun("INSERT INTO screen_history (day, symbol, price, volume, market_cap) VALUES (?, ?, ?, 1000, ?)", [day, sym, price, cap]);
    await put("2026-12-10", "BENF", 2, 9.97e6);        // genuine micro cap, in dollars
    await put("2026-12-10", "AAPL", 352, 5.2e12);       // mega cap
    await put("2026-12-10", "NVDA", 180, 4.4e12);
    await put("2026-12-09", "BADX", 1.5, 9.97e12);      // inflated by the old boot step
    await s.dbRun("INSERT INTO screen_snapshot (symbol, payload, source, as_of, license) VALUES ('VOLX', ?, 'test', '2026-12-01', 'internal')", [JSON.stringify({ symbol: "VOLX", avgVolume: 25500 })]);
    await s.stop({ keep: true });
    for (let i = 0; i < 2; i++) {   // two more boots: nothing changes
      s = await startServer({ dir, shareDb: true });
      const cap = async (sym) => (await s.dbOne("SELECT market_cap AS c FROM screen_history WHERE symbol = ?", [sym])).c;
      assert.equal(await cap("BENF"), 9.97e6);
      assert.equal(await cap("AAPL"), 5.2e12);
      assert.equal(await cap("NVDA"), 4.4e12);
      assert.equal(await cap("BADX"), 9.97e12, "rows added after the markers are not repaired a second time");
      await s.stop({ keep: true });
    }
    // Remove the repair markers: the next boot repairs the inflated row only (and the stored average volume is in shares once).
    s = await startServer({ dir, shareDb: true });
    await s.dbRun("DELETE FROM settings WHERE key IN ('units_cap_repair_2026_12', 'units_avgvol_thousands')");
    await s.stop({ keep: true });
    s = await startServer({ dir, shareDb: true });
    const cap = async (sym) => (await s.dbOne("SELECT market_cap AS c FROM screen_history WHERE symbol = ?", [sym])).c;
    assert.equal(await cap("BADX"), 9.97e6);
    assert.equal(await cap("BENF"), 9.97e6);
    assert.equal(await cap("AAPL"), 5.2e12);
    assert.equal(await cap("NVDA"), 4.4e12);
    assert.equal(JSON.parse((await s.dbOne("SELECT payload FROM screen_snapshot WHERE symbol = 'VOLX'")).payload).avgVolume, 25500000);
    await s.stop({ keep: true });
    s = await startServer({ dir, shareDb: true });
    assert.equal(await cap("BADX"), 9.97e6, "second boot leaves it alone");
    assert.equal(JSON.parse((await s.dbOne("SELECT payload FROM screen_snapshot WHERE symbol = 'VOLX'")).payload).avgVolume, 25500000);
  } finally { await s.stop(); require("node:fs").rmSync(dir, { recursive: true, force: true }); }
});

test("volume alerts skip implausible ratios", async () => {
  const mod = "../lib/data/marketScan";
  const ms = require(mod);
  const orig = ms.scan;
  ms.scan = async () => ({ as_of: new Date().toISOString(), names: [
    { symbol: "OKAY", changePct: 3, move: "up 3.0%", volume: 4e6, avgVolume: 1e6 },
    { symbol: "UNIT", changePct: 3, move: "up 3.0%", volume: 1458e3, avgVolume: 1e3 },
  ] });
  try {
    const fa = require("../lib/fundAlerts");
    const cands = await fa.candidates({ now: new Date() });
    assert.deepEqual(cands.filter((c) => /volume/.test(c.key)).map((c) => c.symbol), ["OKAY"]);
  } finally { ms.scan = orig; }
});
