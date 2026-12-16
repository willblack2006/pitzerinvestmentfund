// PR 7: attention hygiene. Landing page, approvals in the needs-you list, next meeting, duplicate news/trades/alerts,
// one bell count, and the Ask planner's screen group.
const test = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("./helpers");

// ---- Pure pieces ----

test("Ask planner: screening questions get screen_stocks, lookups still do not", () => {
  const askPlan = require("../lib/agents/askPlan");
  const all = ["screen_stocks", "get_idea_screen", "get_holdings", "get_research_overview", "get_allocation", "get_watchlist", "get_recent_filings", "get_alerts", "web_search", "get_comps", "get_news", "get_dcf"];
  for (const q of ["Find stocks with P/E under 15", "Which dividend stocks yield over 4%?", "screen for cheap stocks with high ROE", "Show me stocks with low P/E and growth", "find companies with net cash"]) {
    const p = askPlan.plan(q, all);
    assert.ok(p.groups.includes("screen"), `${q}: screen group (${p.groups})`);
    assert.ok(p.tools.includes("screen_stocks"), `${q}: tool`);
    assert.equal(p.narrowed, true, `${q}: still narrowed`);
  }
  const quote = askPlan.plan("What is NVDA's price?", all);
  assert.ok(!quote.groups.includes("screen"));
  assert.ok(!quote.tools.includes("screen_stocks"));
  // Desk Ideas can screen too.
  assert.ok(require("../lib/agents/workflows/desk").IDEA_TOOLS.includes("screen_stocks"));
});

test("start page: bare address goes to Today, deep links and Holdings reloads stay", async () => {
  const { startPageFor } = await import("../public/router.js");
  assert.equal(startPageFor({ firstRender: true, hash: "", member: true }), "#/today");
  assert.equal(startPageFor({ firstRender: true, hash: "#", member: true, pref: "today" }), "#/today");
  assert.equal(startPageFor({ firstRender: true, hash: "#/", member: true }), null, "#/ is Holdings: a reload stays");
  assert.equal(startPageFor({ firstRender: true, hash: "#/research/NVDA", member: true }), null);
  assert.equal(startPageFor({ firstRender: false, cameFromLanding: true, hash: "#/", member: true }), "#/today", "right after sign-in");
  assert.equal(startPageFor({ firstRender: false, cameFromLanding: true, hash: "#/pitches/3", member: true }), null);
  assert.equal(startPageFor({ firstRender: true, hash: "", member: true, pref: "cockpit" }), "#/cockpit");
  assert.equal(startPageFor({ firstRender: true, hash: "", member: true, pref: "holdings" }), "#/");
  assert.equal(startPageFor({ firstRender: true, hash: "", member: false }), null);
});

test("needs-you: combined list drops vote alerts, counts once, labels stale approvals", async () => {
  const { combineNeeds, staleLabel } = await import("../public/needsYou.js");
  const alerts = { alerts: [
    { type: "vote", level: "action", symbol: "AAPL", title: "Vote open: buy AAPL" },
    { type: "policy", level: "action", title: "Position over cap" },
    { type: "earnings", level: "watch", title: "X reports" },
  ] };
  const needs = {
    approvals: [{ id: 1, kindLabel: "Weekly memo", title: "Weekly memo for the week since 2026-11-20", ageDays: 26, stale: true, link: "#/agents/approvals", runId: 9 }],
    votes: [{ id: 5, symbol: "AAPL", direction: "buy", title: "", link: "#/pitches/5" }],
    mentions: [{ id: 3, by: "Sam", body: "ping", link: "#/chat" }], unreadPersonal: 2, staleDays: 7,
  };
  const c = combineNeeds(alerts, needs);
  assert.deepEqual(c.items.map((i) => i.kind), ["vote", "approval", "alert", "mention"]);
  assert.equal(c.count, 4 + 2);
  assert.equal(staleLabel(c.items[1]), "waiting 26 days");
  assert.equal(staleLabel({ stale: false, ageDays: 2 }), "");
  assert.equal(combineNeeds(null, null).count, 0);
});

test("news: the same story under GOOG and GOOGL shows once, under the symbol it names", () => {
  const mn = require("../lib/marketNews");
  const story = { headline: "Alphabet (GOOGL) unveils chip", url: "https://x.com/a?utm=1", datetime: "2026-12-15T10:00:00Z" };
  const out = mn.dedupeHoldingNews([
    { symbol: "GOOG", items: [{ ...story, url: "https://x.com/a?utm=2" }] },
    { symbol: "GOOGL", items: [story, { headline: "Other", url: "https://x.com/b", datetime: "2026-12-15T09:00:00Z" }] },
    { symbol: "AAPL", items: [{ headline: "Apple thing", url: "https://x.com/c", datetime: "2026-12-15T08:00:00Z" }] },
  ]);
  const by = Object.fromEntries(out.map((g) => [g.symbol, g]));
  assert.equal(by.GOOG, undefined, "GOOG had only the duplicate");
  assert.equal(by.GOOGL.items.length, 2);
  assert.deepEqual(by.GOOGL.alsoSymbols, ["GOOG"]);
  assert.equal(by.AAPL.items.length, 1);
  // Same headline, different URLs and no symbol named: the first group keeps it.
  const two = mn.dedupeHoldingNews([
    { symbol: "BRK.A", items: [{ headline: "Berkshire posts profit", url: "https://a/1", datetime: "x" }] },
    { symbol: "BRK.B", items: [{ headline: "Berkshire  posts profit!", url: "https://b/2", datetime: "x" }] },
  ]);
  assert.deepEqual(two.map((g) => g.symbol), ["BRK.A"]);
});

test("congress trades: one row per member, ticker, date, amount and type", () => {
  const { matchTracked, dedupeTrades } = require("../lib/congressTrades");
  const t = { ticker: "NVDA", type: "Sale", tradeDate: "2026-12-01", amount: "$1,001 - $15,000" };
  const filings = [
    { name: "Pete Sessions", chamber: "House", filingDate: "2026-12-10", url: "u2", trades: [t] },
    { name: "Pete Sessions", chamber: "House", filingDate: "2026-12-05", url: "u1", trades: [{ ...t }, { ...t, type: "Purchase" }] },
    { name: "Other Member", chamber: "Senate", filingDate: "2026-12-06", url: "u3", trades: [t] },
  ];
  const out = matchTracked(filings, ["NVDA"]);
  assert.equal(out.length, 3);
  assert.equal(out.filter((x) => x.member === "Pete Sessions" && x.type === "Sale")[0].filingDate, "2026-12-05", "earliest filing kept");
  assert.equal(dedupeTrades([]).length, 0);
});

// ---- API ----

let s, plain, ai, admin;
test.before(async () => {
  s = await startServer({ shareDb: true });
  await s.ensureAdmin();
  plain = await s.createMember("Plain");
  ai = await s.createMember("Aiguy");
  await s.dbRun("UPDATE members SET canUseAi = 1 WHERE id = ?", [ai.id]);
  // Two weekly memos waiting since late November, and a recent proposal; one open vote; one mention; noisy notifications.
  const old = (d) => `${d} 12:00:00`;
  await s.dbRun("INSERT INTO agent_proposals (kind, title, payload, createdAt) VALUES ('weekly_memo', 'Weekly memo for the week since 2026-11-13: approve to send to members', '{}', ?)", [old("2026-11-20")]);
  await s.dbRun("INSERT INTO agent_proposals (kind, title, payload, createdAt) VALUES ('weekly_memo', 'Weekly memo for the week since 2026-11-20: approve to send to members', '{}', ?)", [old("2026-11-27")]);
  await s.dbRun("INSERT INTO agent_proposals (kind, title, payload) VALUES ('weekly_memo', 'Fresh memo', '{}')");
  await s.dbRun("INSERT INTO pitches (symbol, direction, status, author, title) VALUES ('AAPL', 'buy', 'voting', 'Someone', 'Apple')");
  for (let i = 0; i < 30; i++) await s.dbRun("INSERT INTO notifications (memberId, type, title) VALUES (?, 'agentDigest', 'Digest')", [plain.id]);
  await s.dbRun("INSERT INTO notifications (memberId, type, title) VALUES (?, 'pitchResult', 'Your pitch passed')", [plain.id]);
});
test.after(async () => { await s?.stop(); });

test("needs-you: approvals only for members who can approve; stale ones carry their age", async () => {
  const none = (await s.api("/api/needs-you", { member: plain.cookie })).body;
  assert.equal(none.approvals.length, 0, "a member without AI access is not asked to approve");
  const r = (await s.api("/api/needs-you", { member: ai.cookie })).body;
  assert.equal(r.approvals.length, 3);
  assert.equal(r.counts.staleApprovals, 2);
  assert.ok(r.approvals[0].stale && r.approvals[0].ageDays >= 7 && /2026-11-13/.test(r.approvals[0].title), "oldest first");
  assert.equal(r.approvals[2].stale, false);
  assert.equal(r.approvals[0].link, "#/agents/approvals");
  assert.equal(r.votes.length, 1);
  assert.equal(r.total, 3 + 1 + 0 + 0);
});

test("needs-you: the bell count ignores digest noise but counts personal results", async () => {
  const r = (await s.api("/api/needs-you", { member: plain.cookie })).body;
  assert.equal(r.unreadPersonal, 1, "30 agent digests do not count, the pitch result does");
  assert.equal(r.total, 1 /* vote */ + 1);
  const all = (await s.api("/api/notifications", { member: plain.cookie })).body;
  assert.equal(all.unread, 31, "the inbox itself still lists everything");
});

test("needs-you requires sign-in", async () => {
  assert.equal((await s.api("/api/needs-you")).status, 401);
});

test("data check briefs are admin-only on the briefs list (Today's agent panel)", async () => {
  await s.dbRun("INSERT INTO agent_runs (workflow, status, output, memberId) VALUES ('data_qa', 'done', '{\"title\":\"Data check: 66 mismatches\"}', NULL)");
  await s.dbRun("INSERT INTO agent_runs (workflow, status, output, memberId, symbol) VALUES ('filing_flash', 'done', '{\"headline\":\"AAPL files 8-K\"}', NULL, 'AAPL')");
  const m = (await s.api("/api/agents/briefs", { member: ai.cookie })).body.briefs.map((b) => b.workflow);
  assert.ok(m.includes("filing_flash") && !m.includes("data_qa"));
  const a = (await s.api("/api/agents/briefs", { auth: true })).body.briefs.map((b) => b.workflow);
  assert.ok(a.includes("data_qa"));
});

test("next meeting: soonest planned meeting from today on, in Pacific days; none is a quiet null", async () => {
  const empty = (await s.api("/api/today/next-meeting", { member: plain.cookie })).body;
  assert.equal(empty.meeting, null);
  assert.equal(empty.canAdd, false);
  assert.equal((await s.api("/api/today/next-meeting", { auth: true })).body.canAdd, true);
  const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  await s.dbRun("INSERT INTO meetings (title, meeting_date, status) VALUES ('Old', ?, 'planned')", [day(-10)]);
  await s.dbRun("INSERT INTO meetings (title, meeting_date, status) VALUES ('Later', ?, 'planned')", [day(9)]);
  await s.dbRun("INSERT INTO meetings (title, meeting_date, status) VALUES ('Held', ?, 'held')", [day(2)]);
  await s.dbRun("INSERT INTO meetings (title, meeting_date, status) VALUES ('Soon', ?, 'planned')", [day(4)]);
  const r = (await s.api("/api/today/next-meeting", { member: plain.cookie })).body;
  assert.equal(r.meeting.title, "Soon");
  assert.match(r.meeting.link, /^#\/meetings\/\d+$/);
});

test("alerts: one count source (counts match the rows, no duplicate rows)", async () => {
  const r = (await s.api("/api/alerts", { member: plain.cookie })).body;
  assert.equal(r.counts.action, r.alerts.filter((a) => a.level === "action").length);
  assert.equal(r.counts.watch, r.alerts.filter((a) => a.level === "watch").length);
  const keys = r.alerts.map((a) => `${a.type}|${a.symbol}|${a.title}`);
  assert.equal(new Set(keys).size, keys.length);
});
