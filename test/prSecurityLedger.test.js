// PR 2: join-link takeover, join-link tokens at rest and use caps, idempotent ledger writes, one-time position seed.
const nodeTest = require("node:test");
// Every test here gets a hard timeout so a stuck server or lock can never hang the run.
const test = Object.assign((name, opts, fn) => (typeof opts === "function" ? nodeTest(name, { timeout: 60000 }, opts) : nodeTest(name, { timeout: 60000, ...opts }, fn)), { before: nodeTest.before, after: nodeTest.after });
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { startServer } = require("./helpers");

let s;
test.before(async () => { s = await startServer({ shareDb: true }); await s.ensureAdmin(); });
test.after(async () => { await s?.stop(); });

const mkLink = (body = {}) => s.api("/api/auth/join-link", { method: "POST", auth: true, body });
const join = (token, body) => s.api(`/api/auth/join/${token}`, { method: "POST", body });

test("joining as a legacy PIN-era name does not keep admin, trade or AI access", async () => {
  await s.dbRun("INSERT INTO members (name, role, pinHash, isAdmin, canTrade, canUseAi) VALUES ('Legacy Boss', 'Admin', 'x', 1, 1, 1)");
  const { link } = (await mkLink({ days: 7 })).body;
  const r = await join(link.token, { name: "legacy boss", email: "legacy@test.edu", password: "long-enough-pw" });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual([r.body.member.isAdmin, r.body.member.canTrade], [false, false]);
  const row = await s.dbOne("SELECT isAdmin, canTrade, canUseAi, role FROM members WHERE email = ?", ["legacy@test.edu"]);
  assert.deepEqual([row.isAdmin, row.canTrade, row.canUseAi, row.role], [0, 0, 0, "Analyst"]);
  assert.equal((await s.api("/api/auth/join-link", { member: r.cookie })).status, 403);
  assert.equal((await s.api("/api/transactions", { method: "POST", member: r.cookie, body: { type: "deposit", amount: 1 } })).status, 403);
});

test("join link token is stored hashed and shown once", async () => {
  const made = (await mkLink({ days: 7 })).body.link;
  assert.ok(made.token);
  const stored = await s.dbOne("SELECT token FROM join_links WHERE revokedAt IS NULL");
  assert.equal(stored.token, crypto.createHash("sha256").update(made.token).digest("hex"));
  const got = (await s.api("/api/auth/join-link", { auth: true })).body.link;
  assert.equal(got.token, undefined);
  assert.equal(got.maxUses, 30, "new links default to 30 uses");
  assert.equal((await s.api(`/api/auth/join/${made.token}`)).status, 200);
  assert.equal((await s.api(`/api/auth/join/${stored.token}`)).status, 404, "the stored hash is not a usable link");
});

test("join link use cap is enforced; 0 means unlimited", async () => {
  const one = (await mkLink({ days: 7, maxUses: 1 })).body.link;
  assert.equal(one.maxUses, 1);
  assert.equal((await join(one.token, { name: "Cap One", email: "cap1@test.edu", password: "long-enough-pw" })).status, 201);
  assert.equal((await join(one.token, { name: "Cap Two", email: "cap2@test.edu", password: "long-enough-pw" })).status, 404);
  assert.equal((await s.api(`/api/auth/join/${one.token}`)).status, 404);
  const open = (await mkLink({ days: 7, maxUses: 0 })).body.link;
  assert.equal(open.maxUses, null);
});

test("an old plaintext join link is hashed once at boot and still works", { skip: process.env.DB_DRIVER === "postgres" && "SQLite boot step; on Postgres migration 0024 hashes the column", timeout: 60000 }, async () => {
  const dir = require("node:fs").mkdtempSync(require("node:os").tmpdir() + "/pif-jl-");
  const a = await startServer({ dir });
  try {
    await a.ensureAdmin();
    await a.api("/api/auth/join-link", { method: "POST", auth: true, body: {} });
    await a.dbRun("UPDATE join_links SET token = 'plain-old-token-abc', maxUses = NULL");
    await a.dbRun("DELETE FROM settings WHERE key = 'joinLinksHashed'");
  } finally { await a.stop({ keep: true }); }
  const b = await startServer({ dir });
  try {
    assert.equal((await b.api("/api/auth/join/plain-old-token-abc")).status, 200);
    assert.equal((await b.dbOne("SELECT token FROM join_links")).token.length, 64);
  } finally { await b.stop(); }
});

test("two POSTs with the same Idempotency-Key write one ledger row; different keys write two", async () => {
  const dep = (key, amount = 12345) => s.api("/api/transactions", { method: "POST", auth: true, headers: key ? { "Idempotency-Key": key } : {}, body: { type: "deposit", amount, date: "2026-01-05", note: "idem-test" } });
  const count = async () => (await s.dbOne("SELECT COUNT(*) AS c FROM transactions WHERE note = 'idem-test'")).c;
  const a = await dep("key-aaaaaaaa-1");
  const b = await dep("key-aaaaaaaa-1");
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.deepEqual(b.body, a.body, "same response replayed");
  assert.equal(await count(), 1);
  assert.equal((await dep("key-bbbbbbbb-2")).status, 201);
  assert.equal(await count(), 2);
  // Parallel twins also collapse to one.
  const [p, q] = await Promise.all([dep("key-cccccccc-3", 77), dep("key-cccccccc-3", 77)]);
  assert.deepEqual(p.body, q.body);
  assert.equal(await count(), 3);
  // No key: old behaviour (no dedupe).
  await dep(null, 5); await dep(null, 5);
  assert.equal(await count(), 5);
});

test("a failed attempt is not stored, so the same key can be retried; import and pitch honour keys too", async () => {
  const bad = await s.api("/api/transactions", { method: "POST", auth: true, headers: { "Idempotency-Key": "key-dddddddd-4" }, body: { type: "deposit", amount: -5 } });
  assert.equal(bad.status, 400);
  const ok = await s.api("/api/transactions", { method: "POST", auth: true, headers: { "Idempotency-Key": "key-dddddddd-4" }, body: { type: "deposit", amount: 5, note: "idem-retry" } });
  assert.equal(ok.status, 201);
  const pitch = () => s.api("/api/pitches", { method: "POST", auth: true, headers: { "Idempotency-Key": "key-eeeeeeee-5" }, body: { symbol: "ZZIDEM", direction: "buy", title: "t", thesis: "x" } });
  const [p1, p2] = [await pitch(), await pitch()];
  assert.equal(p1.status, 201, p1.text);
  assert.equal(p2.body.id, p1.body.id);
  assert.equal((await s.dbOne("SELECT COUNT(*) AS c FROM pitches WHERE symbol = 'ZZIDEM'")).c, 1);
});

test("emptied portfolio stays empty across a restart", { skip: process.env.DB_DRIVER === "postgres" && "SQLite boot path" }, async () => {
  const a = await startServer();
  await a.ensureAdmin();
  const rows = (await a.api("/api/positions", { auth: true })).body;
  assert.ok(rows.length > 0, "fresh database is seeded");
  for (const p of rows) assert.equal((await a.api(`/api/positions/${p.id}`, { method: "DELETE", auth: true })).status, 204);
  assert.equal((await a.api("/api/positions", { auth: true })).body.length, 0);
  await a.stop({ keep: true });
  const b = await startServer({ dir: a.dir });
  try {
    const login = await b.api("/api/auth/login", { method: "POST", body: { email: "admin@test.edu", password: "test-admin-password" } });
    assert.equal((await b.api("/api/positions", { member: login.cookie })).body.length, 0);
    assert.ok(!/Seeded \d+ positions/.test(b.log()));
  } finally { await b.stop(); }
});
