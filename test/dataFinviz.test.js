process.env.FINVIZ_MIN_INTERVAL_MS = process.env.FINVIZ_MIN_INTERVAL_MS || "5"; // tests: do not wait the real 5 s between Finviz calls
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const finviz = require("../lib/data/finviz");
const { canExpose } = require("../lib/data/license");
const csv = fs.readFileSync(path.join(__dirname, "fixtures/finviz-screen.csv"), "utf8");

test("normalize maps headers, parses suffixes and quotes, and tags provenance", () => {
  const rows = finviz.normalize(csv, "2026-12-03T00:00:00Z");
  assert.strictEqual(rows.length, 3);
  assert.deepStrictEqual(rows[0], { symbol: "AAPL", name: "Apple Inc.", sector: "Technology", industry: "Consumer Electronics", country: "USA", marketCap: 3500.5e9, pe: 32.1, price: 228.5, changePct: 1.25, volume: 48000000, dividendYield: 0.45, shortFloat: 0.7, source: "finviz", as_of: "2026-12-03T00:00:00Z", license: "internal" });
  assert.strictEqual(rows[1].pe, null);
  assert.strictEqual(rows[2].name, 'Acme "Quoted", Corp');
  assert.strictEqual(rows[2].marketCap, 850e6);
  assert.strictEqual(rows[2].shortFloat, null);
});

test("an export without a Ticker column is rejected loudly", () => {
  assert.throws(() => finviz.normalize('"Foo","Bar"\n"1","2"'), /Ticker/);
});

test("buildFilters turns our filter object into Finviz codes and ignores junk", () => {
  assert.deepStrictEqual(finviz.buildFilters({ marketCap: "large", sector: "Technology", peMax: 18, raw: ["fa_roe_o15", "bad code!"] }), ["cap_large", "sec_technology", "fa_pe_u20", "fa_roe_o15"]);
  assert.deepStrictEqual(finviz.buildFilters({ nonsense: 1 }), []);
});

test("canExpose: members see internal rows, the public does not", () => {
  assert.strictEqual(canExpose({ license: "internal" }, "members"), true);
  assert.strictEqual(canExpose({ license: "internal" }, "public"), false);
  assert.strictEqual(canExpose({ license: "redistributable" }, "public"), true);
});

test("screen sends the token as a query parameter, retries a 429, and never leaks the token in errors", async () => {
  process.env.FINVIZ_API_TOKEN = "secret-token";
  finviz._resetThrottle();
  const urls = [];
  let n = 0;
  const fetchImpl = async (u) => {
    urls.push(u);
    n++;
    if (n === 1) return { status: 429, ok: false, headers: { get: () => "0" } };
    return { status: 200, ok: true, headers: { get: () => null }, text: async () => csv };
  };
  const rows = await finviz.screen({ filters: { marketCap: "large" }, limit: 2 }, { fetchImpl });
  assert.strictEqual(rows.length, 2);
  // one 429 retry, then one request per column slice (the Ticker plus up to 28 columns each)
  assert.strictEqual(urls.length, 1 + Math.ceil((Object.keys(finviz.COLUMN_IDS).length - 1) / 28));
  assert.match(urls[1], /auth=secret-token/);
  assert.match(urls[1], /f=cap_large/);
  await assert.rejects(finviz.screen({}, { fetchImpl: async () => ({ status: 500, ok: false, headers: { get: () => null } }) }), (e) => !String(e.message).includes("secret-token"));
  delete process.env.FINVIZ_API_TOKEN;
  await assert.rejects(finviz.screen({}), /FINVIZ_API_TOKEN/);
});

test("token trims whitespace and quotes, accepts misnamings, and the missing-key message names the variable without the value", () => {
  assert.strictEqual(finviz.token({ FINVIZ_API_TOKEN: '  "abc123"\n' }), "abc123");
  assert.strictEqual(finviz.token({ FINVIZ_API_TOKEN: "'abc123'" }), "abc123");
  assert.strictEqual(finviz.token({ FINVIZ_API_KEY: "k2" }), "k2");
  assert.strictEqual(finviz.token({ FINVIZ_API_TOKEN: "  ", FINVIZ_TOKEN: "k3" }), "k3");
  assert.strictEqual(finviz.keyProblem({ FINVIZ_API_TOKEN: "x" }), null);
  assert.match(finviz.keyProblem({}), /FINVIZ_API_TOKEN is missing/);
  assert.match(finviz.keyProblem({ FINVIZ_API_TOKEN: "" }), /set but empty \(zero characters\)/);
  assert.match(finviz.keyProblem({ FINVIZ_API_TOKEN: ' "" ' }), /only whitespace or quotes/);
  const m = finviz.keyProblem({ FINVIZ_URL: "https://secret-value" });
  assert.match(m, /FINVIZ_URL/);
  assert.ok(!m.includes("secret-value"));
});
