process.env.FINVIZ_MIN_INTERVAL_MS = process.env.FINVIZ_MIN_INTERVAL_MS || "5"; // tests: do not wait the real 5 s between Finviz calls
require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const adb = require("../lib/db");
const finviz = require("../lib/data/finviz");
const universe = require("../lib/data/universe");

test.before(async () => { await require("../lib/db/bootstrap").bootstrap(); process.env.FINVIZ_API_TOKEN = "k"; });
const serve = (map) => async (url) => {
  finviz._resetThrottle();
  const file = Object.keys(map).find((k) => url.includes(k));
  return { status: 200, ok: true, headers: { get: () => null }, text: async () => map[file] };
};

const QUOTE = "Date,Open,High,Low,Close,Volume\n12/03/2026,10,11,9,10.5,1000\n12/01/2026,9,10,8,9.5,900\n12/02/2026,9.5,10,9,x,5\n";
const NEWS = "Title,Source,Date,Url,Category\nFed holds,Reuters,Dec-04-26,https://x.test/a,Market\n,Nobody,Dec-04-26,,\n";
const INS = "Ticker,Owner,Relationship,Date,Transaction,Cost,#Shares,Value ($),SEC Form 4\nAAPL,Doe Jane,CEO,Dec 03 '26,Sale,200.5,\"1,000\",\"200,500\",https://sec.test/f4\n";

test("quoteHistory reads daily bars oldest first and drops unreadable rows", async () => {
  const r = await finviz.quoteHistory("aapl", { fetchImpl: serve({ quote_export: QUOTE }) });
  assert.deepStrictEqual(r.map((x) => [x.day, x.close]), [["2026-12-01", 9.5], ["2026-12-03", 10.5]]);
});

test("a changed quote format raises a clear error", async () => {
  await assert.rejects(finviz.quoteHistory("AAPL", { fetchImpl: serve({ quote_export: "A,B\n1,2\n" }) }), /format changed/);
});

test("news keeps titled rows with their link", async () => {
  const r = await finviz.news({}, { fetchImpl: serve({ news_export: NEWS }) });
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].url, "https://x.test/a");
});

test("insiders reads the trade columns", async () => {
  const r = await finviz.insiders({ symbol: "AAPL" }, { fetchImpl: serve({ insider_export: INS }) });
  assert.strictEqual(r[0].owner, "Doe Jane");
  assert.strictEqual(r[0].transaction, "Sale");
  assert.strictEqual(r[0].url, "https://sec.test/f4");
});

test("dayOf handles the date styles", () => {
  assert.strictEqual(finviz.dayOf("2026-12-04"), "2026-12-04");
  assert.strictEqual(finviz.dayOf("12/04/2026"), "2026-12-04");
  assert.strictEqual(finviz.dayOf("garbage"), null);
});

test("probe reports each export's headers and any parse problem", async () => {
  const r = await finviz.probe({ fetchImpl: serve({ quote_export: QUOTE, news_export: "A,B\n1,2\n", insider_export: INS }) });
  assert.ok(r.quote.ok); assert.ok(r.insider.ok);
  assert.strictEqual(r.news.ok, false);
  assert.deepStrictEqual(r.news.headers, ["A", "B"]);
});

test("backfillTracked fills held names with little history and never overwrites a stored day", async () => {
  await adb.run("INSERT INTO watchlist (symbol) VALUES ('ZZZ') ON CONFLICT DO NOTHING").catch(() => {});
  const now = new Date();
  const d = (n) => new Date(now.getTime() - n * 864e5).toISOString().slice(0, 10);
  const q = `Date,Open,High,Low,Close,Volume\n${d(5)},1,1,1,5,10\n${d(3)},1,1,1,7,10\n`;
  await adb.run("INSERT INTO screen_history (day, symbol, price) VALUES (?, 'ZZZ', 99)", [d(3)]);
  const done = await universe.backfillTracked({ fetchImpl: serve({ quote_export: q }) });
  assert.ok(done.includes("ZZZ"));
  const rows = await adb.many("SELECT day, price FROM screen_history WHERE symbol = 'ZZZ' ORDER BY day");
  assert.deepStrictEqual(rows.map((x) => Number(x.price)), [5, 99]);
});
