require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const express = require("express");
const adb = require("../lib/db");
const { startServer } = require("./helpers");
const { deadline, _reset } = require("../lib/deadline");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function appWith(handler, ms = 50) {
  const app = express();
  app.get("/x", deadline({ ms }), handler);
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

test("deadline: fast response passes through, slow with no cache keeps waiting, slow with cache returns stale", async (t) => {
  _reset();
  let delay = 0, n = 0;
  const s = await appWith(async (req, res) => { const i = ++n; await sleep(delay); res.json({ n: i }); });
  t.after(() => s.close());
  let r = await fetch(s.base + "/x");
  assert.deepStrictEqual([r.status, r.headers.get("x-pif-stale"), (await r.json()).n], [200, null, 1]);
  _reset();
  delay = 150; // slower than the 50ms deadline, nothing cached: waits for the real answer
  r = await fetch(s.base + "/x");
  assert.deepStrictEqual([r.status, r.headers.get("x-pif-stale"), (await r.json()).n], [200, null, 2]);
  r = await fetch(s.base + "/x"); // cached now: stale copy comes back at the deadline
  const body = await r.json();
  assert.strictEqual(r.headers.get("x-pif-stale"), "1");
  assert.deepStrictEqual([body.n, body.stale, typeof body.staleAsOf], [2, true, "string"]);
  await sleep(200); // background run finished and refreshed the cache
  delay = 0;
  r = await fetch(s.base + "/x");
  assert.strictEqual((await r.json()).n, 4);
});

test("errorWatch counts only 500 and 503, not upstream 502s or flagged responses", () => {
  const { counts } = require("../lib/errorWatch");
  assert.ok(counts({ statusCode: 500, locals: {} }));
  assert.ok(counts({ statusCode: 503, locals: {} }));
  assert.ok(!counts({ statusCode: 502, locals: {} }));
  assert.ok(!counts({ statusCode: 500, locals: { upstream: true } }));
  assert.ok(!counts({ statusCode: 404, locals: {} }));
});

test("collector health alerts fire once per flip, and unhandled rejections are rate limited", async () => {
  await require("../lib/db/bootstrap").bootstrap();
  const admin = (await adb.one("INSERT INTO members (name, role, pinHash, passwordHash, isAdmin) VALUES ('Root2', 'Admin', '', 'x', 1) RETURNING id")).id;
  const collectors = require("../lib/collectors");
  collectors.loadAll();
  const name = "finra-short-volume";
  const count = async () => (await adb.many("SELECT id FROM notifications WHERE memberId = ? AND type = 'systemAlert'", [admin])).length;
  const ins = (status) => adb.run("INSERT INTO collector_runs (collector, status, started_at, finished_at, rows) VALUES (?, ?, ?, ?, 0)", [name, status, new Date().toISOString(), new Date().toISOString()]);
  const warehouse = require("../lib/warehouse"); await warehouse.attach();
  collectors._lastHealth.clear();
  for (let i = 0; i < 3; i++) await ins("error");
  const base = await count();
  let flipped = await collectors.checkHealth();
  assert.ok(flipped.some((c) => c.name === name && c.health === "failing"));
  assert.strictEqual(await count(), base + 1);
  await collectors.checkHealth();
  assert.strictEqual(await count(), base + 1, "same state: no repeat");
  const aa = require("../lib/adminAlert"); aa._reset();
  const orig = console.error; console.error = () => {};
  try {
    const t0 = Date.now();
    assert.strictEqual(await aa.onUnhandledRejection(new Error("boom"), t0), true);
    assert.strictEqual(await aa.onUnhandledRejection(new Error("boom2"), t0 + 60000), false);
    assert.strictEqual(await aa.onUnhandledRejection(new Error("boom3"), t0 + 11 * 60000), true);
  } finally { console.error = orig; }
});

test("job lock: second holder is refused until release or expiry", async () => {
  await require("../lib/db/bootstrap").bootstrap();
  const lock = require("../lib/jobLock");
  assert.ok(await lock.acquire("j1", { holder: "A" }));
  assert.ok(!(await lock.acquire("j1", { holder: "B" })));
  assert.ok(await lock.acquire("j1", { holder: "A" }), "holder can renew");
  await lock.release("j1", { holder: "A" });
  assert.ok(await lock.acquire("j1", { holder: "B" }));
  assert.ok(await lock.acquire("j1", { holder: "C", now: Date.now() + 31 * 60 * 1000 }), "expired lease can be taken");
  let ran = 0;
  assert.strictEqual(await lock.withLock("j2", async () => { ran++; }), true);
  await lock.acquire("j3", { holder: "other" });
  assert.strictEqual(await lock.withLock("j3", async () => { ran++; }), false);
  assert.strictEqual(ran, 1);
});

test("healthz: plain is cheap, deep checks the database; index.html is versioned and ?v assets are immutable", async (t) => {
  const s = await startServer();
  t.after(() => s.stop());
  let r = await fetch(s.base + "/healthz");
  assert.deepStrictEqual([r.status, (await r.json()).ok], [200, true]);
  r = await fetch(s.base + "/healthz?deep=1");
  assert.deepStrictEqual([r.status, (await r.json()).deep], [200, true]);
  r = await fetch(s.base + "/");
  const html = await r.text();
  assert.match(html, /<script src="boot\.js\?v=[0-9a-f]{12}"/);
  assert.match(html, /href="style\.css\?v=/);
  assert.match(html, /<script type="module" src="app\.js">/);
  assert.match(r.headers.get("cache-control"), /max-age=0/);
  r = await fetch(s.base + "/style.css?v=abc");
  assert.match(r.headers.get("cache-control"), /immutable/);
  r = await fetch(s.base + "/style.css");
  assert.match(r.headers.get("cache-control"), /max-age=0/);
});

test("deadline: saved copies are per member, drop when prefs change, and expire after the max age", async (t) => {
  _reset();
  const { forgetMember } = require("../lib/deadline");
  const express = require("express");
  let delay = 0, n = 0;
  const app = express();
  app.use((req, res, next) => { req.member = { id: Number(req.get("x-m")) }; next(); });
  app.get("/x", deadline({ ms: 40 }), async (req, res) => { const i = ++n; await sleep(delay); res.json({ n: i, who: req.member.id }); });
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/x`;
  const get = async (m) => { const r = await fetch(base, { headers: { "x-m": String(m) } }); return [r.status, r.headers.get("x-pif-stale"), await r.json()]; };

  await get(1); // member 1 has a saved copy (n=1)
  delay = 120;
  let [status, stale, body] = await get(2); // member 2 must NOT get member 1's copy: it waits for its own answer
  assert.deepStrictEqual([status, stale, body.who], [200, null, 2]);
  [status, stale, body] = await get(1);
  assert.deepStrictEqual([status, stale, body.who], [200, "1", 1]); // own copy served stale
  await sleep(200);

  forgetMember(1); // a changed preference (e.g. benchmark) drops that member's copies
  [status, stale] = await get(1);
  assert.strictEqual(stale, null);
  await sleep(10);

  // Past the max age the slow request errors instead of showing old numbers.
  for (const v of require("../lib/deadline")._last.values()) v.at = Date.now() - 31 * 60 * 1000;
  [status, stale, body] = await get(1);
  assert.deepStrictEqual([status, stale, body.code], [504, null, "timeout"]);
});
