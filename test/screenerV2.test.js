// Screener v2: stocks-only universe, column slices joined by ticker, columns read by number when a header is new,
// style scores, index membership, typical values and coverage for the picker.
require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const finviz = require("../lib/data/finviz");
const { withScores, daysUntil } = require("../lib/data/fields");
const { saveSnapshot, runScreen, parseFilters, fieldInfo, _reset } = require("../lib/data/screen");

const res = (text) => ({ status: 200, ok: true, headers: { get: () => null }, text: async () => text });

test("a header we don't know is read by the column number asked for; \"Dividend\" in column 75 is dollars, not yield", () => {
  const csv = '"No.","Ticker","Dividend Yield","Brand New Name","Dividend","Sales"\n"1","KO","2.80%","61.5","1.94","45754.00"';
  const [r] = finviz.normalize(csv, "2026-12-16T00:00:00Z", [1, 14, 36, 75, 82]);
  assert.strictEqual(r.dividendYield, 2.8);
  assert.strictEqual(r.quickRatio, 61.5);          // column 36, header renamed
  assert.strictEqual(r.dividendAmount, 1.94);      // column 75, never the yield
  assert.strictEqual(r.sales, 45754e6);            // unsuffixed millions, like Market Cap
  // Without the column numbers (or with a different count) nothing is guessed by position.
  const [g] = finviz.normalize(csv, "2026-12-16T00:00:00Z", [1, 14]);
  assert.strictEqual(g.quickRatio, undefined);
  assert.strictEqual(g.dividendAmount, undefined);
});

test("a whole-market pull is asked for in column slices, joined by ticker, and tagged stock / ETF / fund", async () => {
  process.env.FINVIZ_API_TOKEN = "k"; finviz._resetThrottle();
  const seen = [];
  const fetchImpl = async (u) => {
    const url = new URL(u), c = url.searchParams.get("c"), f = url.searchParams.get("f");
    seen.push(c);
    if (f === "ind_stocksonly") return res('"Ticker"\n"AAPL"\n"MSFT"');
    const ids = c.split(",").map(Number);
    const head = ["No.", ...ids.map((n) => ({ 1: "Ticker", 4: "Industry", 6: "Market Cap", 7: "P/E", 33: "Return on Equity", 65: "Price" }[n] || `Col ${n}`))];
    const val = { AAPL: { 4: "Consumer Electronics", 6: "3500000", 7: "30", 33: "150%", 65: "230" }, MSFT: { 4: "Software", 6: "3000000", 7: "35", 33: "35%", 65: "420" }, SPY: { 4: "Exchange Traded Fund", 65: "600" }, PDI: { 4: "Asset Management", 65: "18" } };
    const rows = Object.entries(val).map(([t, v], i) => [String(i + 1), ...ids.map((n) => (n === 1 ? t : v[n] ?? "-"))]);
    return res([head, ...rows].map((r) => r.map((x) => `"${x}"`).join(",")).join("\n"));
  };
  const rows = await finviz.screen({ filters: {}, limit: 100 }, { fetchImpl });
  delete process.env.FINVIZ_API_TOKEN;
  const slices = seen.filter((c) => c !== "1");
  assert.ok(slices.length >= 3, "the 85 columns come in several slices");
  assert.ok(slices.every((c) => c.split(",")[0] === "1" && c.split(",").length <= 29), "each slice starts with the Ticker and has at most 28 more");
  const by = Object.fromEntries(rows.map((r) => [r.symbol, r]));
  assert.strictEqual(by.AAPL.marketCap, 3.5e12);   // slice 1
  assert.strictEqual(by.AAPL.roe, 150);            // slice 2, joined by ticker
  assert.strictEqual(by.AAPL.price, 230);          // slice 3
  assert.deepStrictEqual([by.AAPL.assetType, by.SPY.assetType, by.PDI.assetType], ["Stock", "ETF", "Fund or other"]);
});

test("without the stocks-only list, only ETFs are told apart", () => {
  assert.strictEqual(finviz.assetTypeOf({ symbol: "X", industry: "Exchange Traded Fund" }, null), "ETF");
  assert.strictEqual(finviz.assetTypeOf({ symbol: "X", industry: "Banks" }, null), "Stock");
});

test("style scores rank within the sector, flip 'lower is better', need enough parts, and skip funds", () => {
  const mk = (s, pe, ps, roe) => ({ symbol: s, sector: "Tech", assetType: "Stock", pe, ps, pb: null, roe });
  const rows = [mk("A", 10, 1), mk("B", 20, 2), mk("C", 30, 3), mk("D", 40, 4), mk("E", 50, 5), mk("F", -5, 6), { symbol: "ETF1", sector: "Tech", assetType: "ETF", pe: 5, ps: 0.5 }];
  withScores(rows);
  const by = Object.fromEntries(rows.map((r) => [r.symbol, r]));
  assert.strictEqual(by.A.valueScore, 100);        // cheapest on both
  assert.strictEqual(by.E.valueScore, 10);         // P/E most expensive of 5 (0), P/S 5th of 6 (20) -> 10
  assert.strictEqual(by.F.valueScore, null);       // a negative P/E doesn't count, so only 1 part
  assert.strictEqual(by.ETF1.valueScore, null);
  assert.strictEqual(by.A.qualityScore, null);     // no quality parts at all
});

test("days to earnings reads Finviz's date and ignores past or yearless dates", () => {
  const now = Date.parse("2027-01-20T15:00:00Z");
  assert.strictEqual(daysUntil("1/29/2027 4:30:00 PM", now), 9);
  assert.strictEqual(daysUntil("2027-01-20", now), 0);
  assert.strictEqual(daysUntil("Jan 29 AMC", now), null);
  assert.strictEqual(daysUntil("1/02/2027", now), null);
});

test("the screener shows stocks only by default, matches index membership by part, and describes typical values", async () => {
  await require("../lib/db/bootstrap").bootstrap();
  const row = (symbol, o) => ({ symbol, source: "finviz", as_of: "2026-12-15T21:30:00Z", license: "internal", sector: "Technology", assetType: "Stock", ...o });
  await saveSnapshot([
    ...Array.from({ length: 24 }, (_, i) => row(`S${i}`, { marketCap: (i + 1) * 1e9, pe: 10 + i, ps: 1 + i, index: i < 3 ? "DJIA, NDX, S&P 500" : i < 6 ? "S&P 500" : null })),
    row("SPY", { assetType: "ETF", sector: "Financial", marketCap: null, pe: null }),
    row("PDI", { assetType: "Fund or other", sector: "Financial" }),
  ]);
  _reset();
  const def = await runScreen({});
  assert.strictEqual(def.total, 24);
  assert.strictEqual(def.hiddenFunds, 2);
  assert.strictEqual((await runScreen({ universe: "all" })).total, 26);
  const sp = await runScreen({ filters: parseFilters([{ field: "index", op: "in", value: ["S&P 500"] }]).filters });
  assert.strictEqual(sp.matched, 6);
  const info = await fieldInfo();
  const pe = info.fields.find((f) => f.key === "pe");
  assert.strictEqual(pe.coverage, 1);
  assert.strictEqual(pe.typical.p50, 21);
  assert.deepStrictEqual(info.values.index.map((v) => v.value), ["DJIA", "NDX", "S&P 500"]);
  assert.deepStrictEqual(info.values.assetType.map((v) => [v.value, v.count]), [["ETF", 1], ["Fund or other", 1], ["Stock", 24]]);
  assert.ok(info.fields.find((f) => f.key === "valueScore").available);
});
