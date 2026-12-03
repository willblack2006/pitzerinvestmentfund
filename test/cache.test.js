const { test } = require("node:test");
const assert = require("node:assert");
process.env.DB_PATH = require("path").join(require("os").tmpdir(), `pif-cache-${process.pid}.db`);
const adb = require("../lib/db");
const { cached, setCached, getCached, purgeExpired } = require("../lib/cache");

test("concurrent callers share one fetch", async () => {
  let calls = 0;
  const f = async () => { calls++; await new Promise((r) => setTimeout(r, 20)); return { n: 1 }; };
  const [a, b] = await Promise.all([cached("t:dedupe", 60, "test", f), cached("t:dedupe", 60, "test", f)]);
  assert.deepStrictEqual(a, b);
  assert.strictEqual(calls, 1);
});

test("an expired copy stands in when the fetch fails; with none the error propagates", async () => {
  await setCached("t:stale", { v: 1 }, -10, "test");
  assert.strictEqual(await getCached("t:stale"), null);
  assert.deepStrictEqual(await cached("t:stale", 60, "test", async () => { throw new Error("429"); }), { v: 1 });
  await assert.rejects(cached("t:none", 60, "test", async () => { throw new Error("429"); }), /429/);
});

test("undefined results are not cached; purge drops rows past the grace window", async () => {
  await cached("t:undef", 60, "test", async () => undefined);
  assert.strictEqual(await adb.one("SELECT 1 FROM api_cache WHERE cache_key='t:undef'"), null);
  await setCached("t:old", { v: 1 }, -5 * 24 * 3600, "test");
  assert.ok((await purgeExpired()) >= 1);
  assert.strictEqual(await adb.one("SELECT 1 FROM api_cache WHERE cache_key='t:old'"), null);
});

test("requestAge records the oldest cached row a request used", async () => {
  const { requestAge } = require("../lib/cache");
  await adb.run("INSERT INTO api_cache (cache_key, payload, fetched_at, expires_at, source) VALUES ('t:age', '{}', '2026-01-01 00:00:00', '2999-01-01 00:00:00', 'test') ON CONFLICT (cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at, expires_at = excluded.expires_at");
  const store = {};
  await requestAge.run(store, async () => {
    await cached("t:age", 60, "test", async () => ({}));
    await cached("t:fresh", 60, "test", async () => ({}));
  });
  assert.strictEqual(store.oldest, "2026-01-01T00:00:00.000Z");
});

test("callTool reports the age of cached rows a direct-source tool used", async () => {
  const tools = require("../lib/agents/tools");
  tools.TOOLS.t_direct = { name: "t_direct", run: async () => { await cached("t:age", 60, "test", async () => ({})); return { data: {}, source_url: null, as_of: "now", cached: null }; } };
  const out = await tools.callTool("t_direct", {});
  assert.strictEqual(out.as_of, "2026-01-01T00:00:00.000Z");
  assert.strictEqual(out.cached, true);
  delete tools.TOOLS.t_direct;
});

test("a DCF with negative starting FCF is not computed", () => {
  const { dcfValue, workbench } = require("../lib/dcf");
  assert.strictEqual(dcfValue({ fcf: -50, g: 0.1, gT: 0.025, r: 0.09, shares: 10 }), null);
  assert.match(workbench({ fcf: -50, shares: 10 }, { g: 0.1, gT: 0.025, r: 0.09 }).error, /not positive/);
});
