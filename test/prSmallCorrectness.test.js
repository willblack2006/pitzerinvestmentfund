// Wave 1 PR 5: small correctness batch (fetch timeouts, Finviz throttle, Beneish, insider sells).
const test = require("node:test");
const assert = require("node:assert");

test("fetchTimeout: times out cleanly, hides query strings, enforces the size cap", async () => {
  const { fetchTimeout, safeUrl } = require("../lib/fetchTimeout");
  assert.strictEqual(safeUrl("https://x.test/a/b?crumb=SECRET&token=T"), "https://x.test/a/b");
  const hang = (url, { signal }) => new Promise((_, rej) => { const keep = setTimeout(() => {}, 1000); signal.addEventListener("abort", () => { clearTimeout(keep); rej(signal.reason); }); }); // AbortSignal.timeout timers are unref'd
  await assert.rejects(fetchTimeout("https://x.test/p?token=SECRET", {}, { ms: 20, fetchImpl: hang }), (e) => e.code === "ETIMEOUT" && /timed out/.test(e.message) && !/SECRET/.test(e.message));
  await assert.rejects(fetchTimeout("https://x.test/p?token=SECRET", {}, { fetchImpl: async () => { throw new TypeError("fetch failed"); } }), (e) => !/SECRET/.test(e.message));
  const big = async () => ({ ok: true, headers: { get: () => "999999" } });
  await assert.rejects(fetchTimeout("https://x.test/", {}, { maxBytes: 1000, fetchImpl: big }), (e) => e.code === "ETOOBIG");
  const ok = await fetchTimeout("https://x.test/", {}, { maxBytes: 10, fetchImpl: async () => ({ ok: true, headers: { get: () => null } }) });
  assert.ok(ok.ok);
});

test("yahoo errors carry no query string (crumb)", async () => {
  const yahoo = require("../lib/sources/yahoo");
  const real = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 401, headers: { get: () => null } });
  try {
    await assert.rejects(yahoo.getChart("ZZTEST", "1y", "1d"), (e) => /401/.test(e.message) && !/crumb|range=|\?/.test(e.message));
  } finally { globalThis.fetch = real; }
});

test("finviz throttle: one request per interval, bursts queue in order and never fail", async () => {
  process.env.FINVIZ_API_TOKEN = "tok";
  process.env.FINVIZ_MIN_INTERVAL_MS = "60";
  const finviz = require("../lib/data/finviz");
  finviz._resetThrottle();
  const times = [];
  const fetchImpl = async () => { times.push(Date.now()); return { status: 200, ok: true, headers: { get: () => null }, text: async () => "Ticker\nAAA\n" }; };
  const t0 = Date.now();
  await Promise.all(Array.from({ length: 5 }, () => finviz.fetchText({}, { fetchImpl })));
  assert.strictEqual(times.length, 5);
  for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 50, `gap ${times[i] - times[i - 1]}`);
  assert.ok(Date.now() - t0 >= 4 * 55);
  delete process.env.FINVIZ_MIN_INTERVAL_MS;
  delete process.env.FINVIZ_API_TOKEN;
});

const F = require("../lib/fundamentals");
test("Beneish LVGI uses (current liabilities + long-term debt) / total assets and lists imputed indices", () => {
  const yr = (o) => ({ receivables: 100, revenue: 1000, grossProfit: 400, currentAssets: 500, ppe: 300, totalAssets: 1000, depreciation: 50, sga: 100, netIncome: 80, operatingCashFlow: 90, ...o });
  // Total liabilities identical in both years (so the old formula gives LVGI = 1), but the mix shifts.
  const prior = yr({ totalLiabilities: 600, currentLiabilities: 100, longTermDebt: 100 });
  const cur = yr({ totalLiabilities: 600, currentLiabilities: 200, longTermDebt: 200 });
  const b = F.beneish(cur, prior);
  assert.ok(Math.abs(b.indices.LVGI - 2) < 1e-9, `LVGI ${b.indices.LVGI}`); // (400/1000) / (200/1000)
  assert.deepStrictEqual(b.imputed, []);
  const sparse = F.beneish({ ...cur, currentLiabilities: null }, prior);
  assert.ok(sparse.imputed.includes("LVGI") && sparse.indices.LVGI === 1);
  assert.strictEqual(sparse.imputed, sparse.missing);
});

test("insider sells get no new-position stake bonus and never raise the score", () => {
  const { scoreInsiders } = require("../lib/insiderSignals");
  const now = new Date("2025-06-30");
  const row = (code, change) => ({ name: "Dee", transactionDate: "2025-06-15", transactionCode: code, change, transactionPrice: 100, share: 100000, isDerivative: false });
  const sell = scoreInsiders([row("S", -500)], { now });
  // 500 sh x $100 = $50k: size = 0.5 + 0.5*log10(3) = 0.7386, weight 0.6 (new insider) x decay ~0.97 -> about -4
  assert.ok(sell.score < 0 && sell.score >= -5, `sell score ${sell.score}`);
  const sellers = scoreInsiders([row("S", -500), row("S", -900)], { now });
  assert.ok(sellers.score <= sell.score);
  assert.ok(scoreInsiders([row("P", 500)], { now }).score > 0);
});
