require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const adb = require("../lib/db");

test("the daily briefing lists moves and new events on tracked names only, and what is waiting", async () => {
  await require("../lib/db/bootstrap").bootstrap();
  if (adb.driver !== "postgres") { await require("../lib/warehouse").attach(); for (const ddl of require("../lib/altEvents").DDL) await adb.exec(ddl); }
  await adb.run("DELETE FROM positions");
  await adb.run("DELETE FROM watchlist");
  await adb.run("INSERT INTO positions (symbol, shares, lastPrice, avgCost, totalCost, marketValue) VALUES ('AAA', 1, 10, 10, 10, 10)");
  await adb.run("INSERT INTO watchlist (symbol) VALUES ('CCC')");
  const as_of = new Date().toISOString();
  await require("../lib/data/screen").saveSnapshot([
    { symbol: "AAA", name: "Aaa", price: 10, changePct: -3.5, marketCap: 5e9, source: "finviz", as_of, license: "internal" },
    { symbol: "CCC", name: "Ccc", price: 30, changePct: 0.5, marketCap: 3e9, source: "finviz", as_of, license: "internal" },
    { symbol: "ZZZ", name: "Zzz", price: 5, changePct: 9, marketCap: 3e9, source: "finviz", as_of, license: "internal" },
  ]);
  const today = new Date().toISOString().slice(0, 10), old = new Date(Date.now() - 20 * 864e5).toISOString().slice(0, 10);
  const ev = (id, ticker, kind, filed, source = "sec_form4") => adb.run(`INSERT INTO ${adb.driver === "postgres" ? "events" : "alt_events"} (source, source_id, ticker, kind, title, filed_date, as_of, license) VALUES (?, ?, ?, ?, ?, ?, ?, 'internal')`, [source, id, ticker, kind, `${kind} on ${ticker}`, filed, as_of]);
  await ev("1", "AAA", "insider", today);
  await ev("2", "AAA", "congress", today, "congress_ptr");
  await ev("3", "AAA", "insider", old);      // too old
  await ev("4", "ZZZ", "insider", today);    // not tracked
  require("../lib/agents/workflows");   // registers the proposal kinds
  await require("../lib/agents/proposals").propose({ kind: "weekly_memo", title: "Weekly memo: approve", payload: {} });
  const b = await require("../lib/fundBriefing").build();
  assert.deepStrictEqual(b.movers.map((m) => m.symbol), ["AAA"]);          // only moves of 2% or more, only tracked names
  assert.deepStrictEqual(b.events.map((e) => e.kind).sort(), ["congress", "insider"]);
  assert.strictEqual(b.events.find((e) => e.kind === "congress").internal, true);
  assert.ok(b.events.every((e) => e.owned && e.link));
  assert.strictEqual(b.waiting.proposalCount, 1);
});
