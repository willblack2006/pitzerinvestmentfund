// PUBLIC_READ_ONLY=1 lets signed-out visitors read the members-only pages, while writes, admin
// pages, the fund chat and personal data stay behind sign-in, and no AI call can start.
const test = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("./helpers");

test("public read-only mode: guests read, never write or spend", async (t) => {
  const prev = process.env.PUBLIC_READ_ONLY;
  process.env.PUBLIC_READ_ONLY = "1";
  const s = await startServer();
  if (prev === undefined) delete process.env.PUBLIC_READ_ONLY; else process.env.PUBLIC_READ_ONLY = prev;
  t.after(() => s.stop?.());
  await s.api("/api/settings", { auth: true }); // creates the first admin

  const session = await s.api("/api/auth/session");
  assert.equal(session.body.member, null);
  assert.equal(session.body.publicReadOnly, true);

  for (const p of ["/api/feed", "/api/theses", "/api/agents/overview", "/api/agents/stats", "/api/memory", "/api/members"]) {
    const r = await s.api(p);
    assert.equal(r.status, 200, `${p} readable as a guest: ${r.text.slice(0, 120)}`);
  }
  const members = await s.api("/api/members");
  assert.ok(members.body.every((m) => !("email" in m)), "guests never see emails");

  for (const p of ["/api/chat/messages", "/api/notes", "/api/prefs", "/api/notifications", "/api/my-alerts", "/api/activity"]) {
    assert.equal((await s.api(p)).status, 401, `${p} stays members-only`);
  }
  for (const p of ["/api/admin/ai-spend", "/api/admin/data-health", "/api/auth/join-link"]) {
    assert.equal((await s.api(p)).status, 401, `${p} stays admin-only`);
  }
  assert.equal((await s.api("/api/research/NVDA/news-triage", { method: "POST", body: {} })).status, 401, "AI runs need sign-in");
  assert.equal((await s.api("/api/notes", { method: "POST", body: { symbol: "NVDA", body: "x" } })).status, 401, "writes need sign-in");
});

test("public read-only mode is off by default", async (t) => {
  const prev = process.env.PUBLIC_READ_ONLY;
  delete process.env.PUBLIC_READ_ONLY;
  const s = await startServer();
  if (prev !== undefined) process.env.PUBLIC_READ_ONLY = prev;
  t.after(() => s.stop?.());
  assert.equal((await s.api("/api/feed")).status, 401);
  assert.equal((await s.api("/api/auth/session")).body.publicReadOnly, false);
});

test("no OpenAI call starts while serving a guest", async () => {
  const auth = require("../middleware/auth");
  const ai = require("../lib/sources/openai");
  const prevKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "sk-test";
  process.env.PUBLIC_READ_ONLY = "1";
  try {
    const req = { method: "GET", path: "/feed", headers: {}, member: undefined };
    req._member = null;
    const res = { set() {}, status() { return this; }, json() {} };
    await new Promise((resolve, reject) => auth.requireSignedIn(req, res, () => {
      assert.equal(req.member.isGuest, true);
      ai.respond({ system: "s", user: "u" }).then(() => reject(new Error("should refuse")), (err) => { assert.equal(err.code, "signin_required"); resolve(); });
    }));
  } finally {
    delete process.env.PUBLIC_READ_ONLY;
    if (prevKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prevKey;
  }
});
