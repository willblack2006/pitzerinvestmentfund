// AI out of credits: typed error, circuit breaker, probe, admin-only grouped failure notices.
require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert/strict");
const adb = require("../lib/db");
const quota = require("../lib/llm/quota");
const openai = require("../lib/sources/openai");

const BILLING = { error: { message: "You exceeded your current quota, please check your plan and billing details. https://platform.openai.com/account/billing", type: "insufficient_quota", code: "insufficient_quota" } };
const reply = (status, json) => async () => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => json });

test.beforeEach(async () => { await quota.clear(); await adb.run("DELETE FROM settings WHERE key = 'ai_quota_notified_day'"); await adb.run("DELETE FROM notifications"); });

test("isQuotaFailure: billing errors yes, rate limits no", () => {
  assert.ok(quota.isQuotaFailure({ status: 429, code: "insufficient_quota" }));
  assert.ok(quota.isQuotaFailure({ status: 400, type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." }));
  assert.ok(quota.isQuotaFailure({ status: 402 }));
  assert.ok(!quota.isQuotaFailure({ status: 429, code: "rate_limit_exceeded", message: "Rate limit reached" }));
  assert.ok(!quota.isQuotaFailure({ status: 500, message: "server error" }));
  assert.equal(quota.safeText("You exceeded your current quota, see https://platform.openai.com/x"), quota.MESSAGE);
  assert.equal(quota.safeText("Something else"), "Something else");
});

test("OpenAI quota error becomes ai_quota with a plain message, trips the breaker, then refuses without calling the vendor", async () => {
  process.env.OPENAI_API_KEY = "sk-test";
  const realFetch = global.fetch;
  let calls = 0;
  global.fetch = async (...a) => { calls++; return reply(429, BILLING)(...a); };
  try {
    await assert.rejects(() => openai.postResponses({ model: "m", input: [] }), (e) => {
      assert.equal(e.code, "ai_quota");
      assert.equal(e.message, quota.MESSAGE);
      assert.ok(!/http|openai\.com|billing/i.test(e.message));
      return true;
    });
    assert.equal(calls, 1, "a quota error is not retried");
    assert.equal(await quota.isTripped("openai"), true);
    await assert.rejects(() => openai.respond({ system: "s", user: "u" }), (e) => e.code === "ai_quota");
    assert.equal(calls, 1, "tripped: no vendor call");
    // The budget check (used by every run and provider call) refuses too, as a BudgetError so runs end 'refused'.
    const budget = require("../lib/agents/budget");
    await assert.rejects(() => budget.check(), (e) => e instanceof budget.BudgetError && e.code === "ai_quota");
    assert.equal((await budget.status()).aiPaused, true, "the only configured provider is out of credits");
  } finally { global.fetch = realFetch; delete process.env.OPENAI_API_KEY; }
});

test("runs.run refuses at once while tripped: no run row", async () => {
  await quota.trip("openai");
  const runs = require("../lib/agents/runs");
  const before = (await adb.one("SELECT COUNT(*) AS c FROM agent_runs")).c;
  await assert.rejects(() => runs.run({ workflow: "bear_case", symbol: "AAPL" }, async () => ({})), (e) => e.code === "ai_quota");
  assert.equal((await adb.one("SELECT COUNT(*) AS c FROM agent_runs")).c, before);
});

test("admins are told at most once a day", async () => {
  const admin = Number((await adb.run("INSERT INTO members (name, role, pinHash, isAdmin, passwordHash) VALUES ('Quota Admin', 'Admin', '', 1, 'x')")).lastInsertRowid);
  const member = Number((await adb.run("INSERT INTO members (name, role, pinHash, isAdmin, passwordHash) VALUES ('Quota Member', 'Analyst', '', 0, 'x')")).lastInsertRowid);
  await quota.trip("openai");
  await quota.clear(); await quota.trip("openai"); await quota.trip("anthropic");
  const notes = await adb.many("SELECT memberId, type FROM notifications WHERE title LIKE 'AI credits%'");
  assert.deepEqual(notes.map((n) => n.memberId), [admin]);
  assert.ok(!notes.some((n) => n.memberId === member));
});

test("probe: one real call per interval; success un-trips", async () => {
  const t0 = Date.now();
  await quota.trip("openai", { now: t0 });
  let calls = 0;
  assert.equal(await quota.probe({ now: t0 + 60e3, call: async () => { calls++; } }), "waiting");
  assert.equal(calls, 0);
  assert.equal(await quota.probe({ now: t0 + quota.PROBE_EVERY_MS + 1, call: async () => { calls++; throw new quota.AiQuotaError(); } }), "still_out");
  assert.equal(calls, 1);
  assert.equal(await quota.probe({ now: t0 + quota.PROBE_EVERY_MS + 2, call: async () => { calls++; } }), "waiting", "the failed probe reset the clock");
  assert.equal(await quota.probe({ force: true, call: async () => { calls++; } }), "resumed");
  assert.equal(await quota.isTripped("openai"), false);
});

test("screen NL falls back to keyword rules when AI is out of credits", async () => {
  const nl = require("../lib/data/screenNl");
  nl._reset();
  const out = await nl.translate({ text: "profitable small-cap stocks with P/E under 20" }, { complete: async () => { throw new quota.AiQuotaError(); } });
  assert.equal(out.fallback, true);
  assert.ok(out.filters.length >= 3);
  assert.match(out.note, /AI is paused/);
  await assert.rejects(() => nl.translate({ text: "something vague and wonderful" }, { complete: async () => { throw new quota.AiQuotaError(); } }), (e) => e.code === "ai_quota");
});

test("agent failure and data-check notices: admin-only, grouped per day, updated not duplicated", async () => {
  const notify = require("../lib/notify");
  const admin = Number((await adb.run("INSERT INTO members (name, role, pinHash, isAdmin, passwordHash) VALUES ('Group Admin', 'Admin', '', 1, 'x')")).lastInsertRowid);
  const member = Number((await adb.run("INSERT INTO members (name, role, pinHash, isAdmin, passwordHash) VALUES ('Group Member', 'Analyst', '', 0, 'x')")).lastInsertRowid);
  // A member can never receive these types, even if a caller asks.
  assert.deepEqual(await notify.notify([admin, member], { type: "agentHealth", title: "x failed 3 runs in a row", link: "#/agents/stats/w1" }), [admin]);
  await adb.run("DELETE FROM notifications");
  await notify.notifyGrouped([admin, member], { type: "agentHealth", title: "bear_case failed 3 runs in a row", link: "#/agents/stats/w9" });
  await notify.notifyGrouped([admin, member], { type: "agentHealth", title: "bear_case failed 40 runs in a row", link: "#/agents/stats/w9" });
  const rows = await adb.many("SELECT memberId, title FROM notifications WHERE link = '#/agents/stats/w9'");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].memberId, admin);
  assert.match(rows[0].title, /40 runs/);
});

test("boot cleanup marks old failure and data-check notices read for non-admins only", async () => {
  const admin = Number((await adb.run("INSERT INTO members (name, role, pinHash, isAdmin, passwordHash) VALUES ('Clean Admin', 'Admin', '', 1, 'x')")).lastInsertRowid);
  const member = Number((await adb.run("INSERT INTO members (name, role, pinHash, isAdmin, passwordHash) VALUES ('Clean Member', 'Analyst', '', 0, 'x')")).lastInsertRowid);
  const put = (id, type, title) => adb.run("INSERT INTO notifications (memberId, type, title) VALUES (?, ?, ?)", [id, type, title]);
  await put(member, "agentHealth", "bear_case failed 936 runs in a row"); await put(member, "agentBrief", "Data check: 66 mismatches"); await put(member, "agentBrief", "NVDA 10-Q: strong quarter");
  await put(admin, "agentHealth", "bear_case failed 936 runs in a row");
  await adb.run("DELETE FROM settings WHERE key = 'notify_noise_cleanup_2026_12'");
  // SQLite runs the sync step while db.js loads; Postgres runs the async one from lib/db/bootstrap.js at boot.
  if (adb.driver === "postgres") await require("../lib/db/notifyCleanup").cleanupNotifyNoise();
  else require("../lib/schema/zNotifyCleanup")(require("../db"));
  const unread = async (id) => (await adb.many("SELECT title FROM notifications WHERE memberId = ? AND readAt IS NULL", [id])).map((r) => r.title);
  assert.deepEqual(await unread(member), ["NVDA 10-Q: strong quarter"]);
  assert.equal((await unread(admin)).length, 1);
  assert.equal((await adb.many("SELECT id FROM notifications WHERE memberId = ?", [member])).length, 3, "nothing deleted");
});
