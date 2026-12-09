const test = require("node:test");
const assert = require("node:assert");

let kit;
test.before(async () => { kit = await import("../public/ui/tableData.js"); });

test("CSV escapes commas, quotes and newlines; nulls are empty", () => {
  assert.strictEqual(kit.csvField("a,b"), '"a,b"');
  assert.strictEqual(kit.csvField('say "hi"'), '"say ""hi"""');
  assert.strictEqual(kit.csvField("l1\nl2"), '"l1\nl2"');
  assert.strictEqual(kit.csvField(null), "");
  assert.strictEqual(kit.csvField(undefined), "");
  assert.strictEqual(kit.csvField(0), "0");
  assert.strictEqual(kit.toCsv([["Ticker", "Note"], ["AAPL", null], ["MSFT", "up, \"way\" up"]]), 'Ticker,Note\r\nAAPL,\r\nMSFT,"up, ""way"" up"\r\n');
});

test("TSV keeps the grid intact and nulls are empty", () => {
  assert.strictEqual(kit.toTsv([["a", null, "x\ty\nz"], [1, 2.5, ""]]), "a\t\tx y z\n1\t2.5\t\n");
});

test("tableMatrix uses labels and value accessors", () => {
  const m = kit.tableMatrix([{ key: "s", label: "Ticker" }, { key: "p", label: "Price", value: (r) => r.p * 2 }], [{ s: "A", p: 2 }]);
  assert.deepStrictEqual(m, [["Ticker", "Price"], ["A", 4]]);
});

test("view state: URL beats prefs beats defaults; writing drops defaults and keeps other keys", () => {
  const d = { period: "all", sort: "marketValue" };
  assert.deepStrictEqual(kit.readViewState("#/holdings?period=ytd", d, { period: "1m", sort: "gain" }), { period: "ytd", sort: "gain" });
  assert.deepStrictEqual(kit.readViewState("#/holdings", d, {}), d);
  assert.strictEqual(kit.writeViewState("#/holdings", { period: "ytd" }, d), "#/holdings?period=ytd");
  assert.strictEqual(kit.writeViewState("#/holdings?period=ytd&q=x", { period: "all" }, d), "#/holdings?q=x");
  assert.strictEqual(kit.writeViewState("#/transactions?type=buy", { symbol: "AAPL" }), "#/transactions?type=buy&symbol=AAPL");
});
