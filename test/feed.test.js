// Team feed (WS7): privacy, filters, comments, @mentions, reactions, sharing runs, follow-ups,
// follow notifications and the activity hooks. In-process against a throwaway database; the
// agent runner for @mentions is injected, so no model is called.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pif-feed-")), "feed.db");
process.env.OPENAI_API_KEY = "test-key";

const adb = require("../lib/db");
const feed = require("../lib/platform/feed");
const query = require("../lib/feed/query");
const comments = require("../lib/feed/comments");
const share = require("../lib/feed/share");
const follows = require("../lib/feed/follows");
const activity = require("../lib/feed/activity");
const agentsInfo = require("../lib/feed/agents");
const presence = require("../lib/feed/presence");
const mentions = require("../lib/feed/mentions");

async function member(name, { isAdmin = 0, canUseAi = 1 } = {}) {
  const { id } = await adb.one("INSERT INTO members (name, role, pinHash, email, passwordHash, isAdmin, canUseAi, active) VALUES (?, 'analyst', 'x', ?, 'x:y', ?, ?, 1) RETURNING id",
    [name, `${name.toLowerCase().replace(/\s+/g, ".")}@t.edu`, isAdmin, canUseAi]);
  return { id, name, isAdmin: !!isAdmin, canUseAi: !!canUseAi };
}
async function agent(slug, { ownerId = null, visibility = "team", kind = "custom", name = slug } = {}) {
  return (await adb.one("INSERT INTO agents (slug, name, kind, workflow, ownerId, visibility, spec) VALUES (?, ?, ?, 'engine', ?, ?, ?) RETURNING id",
    [slug, name, kind, ownerId, visibility, JSON.stringify({ v: 1, scope: { universe: "holdings" }, triggers: [{ type: "schedule", preset: "premarket" }], steps: [{ id: "a1", type: "ai" }] })])).id;
}

let ana, ben, admin, viv, teamAgent, privAgent;
test.before(async () => {
  await require("../lib/db/bootstrap").bootstrap();
  ana = await member("Ana Lyst"); ben = await member("Ben Chart"); admin = await member("Ada Min", { isAdmin: 1 }); viv = await member("Viv NoAi", { canUseAi: 0 });
  teamAgent = await agent("nvda-watch", { ownerId: ana.id, name: "NVDA watch" });
  privAgent = await agent("secret-sauce", { ownerId: ana.id, visibility: "private", name: "Secret sauce" });
  await adb.run("INSERT INTO positions (symbol, shares, lastPrice) VALUES ('NVDA', 10, 100) ON CONFLICT (symbol) DO NOTHING");
});

test("privacy: private agents' posts show only to the owner and admins", async () => {
  const pub = await feed.post({ kind: "agent_brief", actorType: "agent", agentId: teamAgent, symbol: "NVDA", title: "NVDA brief" });
  const sec = await feed.post({ kind: "agent_brief", actorType: "agent", agentId: privAgent, symbol: "XOM", title: "Private brief" });
  const ids = async (m) => (await query.list(m)).items.map((i) => i.id);
  assert.ok((await ids(ben)).includes(pub));
  assert.ok(!(await ids(ben)).includes(sec), "Ben can't see Ana's private agent");
  assert.ok((await ids(ana)).includes(sec));
  assert.ok((await ids(admin)).includes(sec));
  assert.equal(await query.get(ben, sec), null);
  assert.deepEqual((await query.audience(await query.rawItem(sec))).sort(), [ana.id, admin.id].sort());
  assert.equal(await query.audience(await query.rawItem(pub)), null);
});

test("filters: holdings, mine, followed, high, ticker, member", async () => {
  const trade = await feed.post({ kind: "trade_executed", actorType: "member", actorId: ben.id, symbol: "AAPL", title: "Bought AAPL", importance: "high" });
  const hold = (await query.list(ben, { filter: "holdings" })).items;
  assert.ok(hold.every((i) => i.symbol === "NVDA") && hold.length > 0);
  assert.ok((await query.list(ana, { filter: "mine" })).items.every((i) => i.agent?.ownerId === ana.id || i.actor.id === ana.id));
  assert.deepEqual((await query.list(ben, { filter: "high" })).items.map((i) => i.id), [trade]);
  assert.deepEqual((await query.list(ben, { symbol: "aapl" })).items.map((i) => i.id), [trade]);
  assert.ok((await query.list(ana, { memberId: ben.id })).items.some((i) => i.id === trade));
  assert.equal((await query.list(ben, { filter: "followed" })).items.length, 0);
  await follows.follow(ben, teamAgent);
  assert.ok((await query.list(ben, { filter: "followed" })).items.length > 0);
  await follows.unfollow(ben, teamAgent);
});

test("unread: own actions never count, markRead moves the marker", async () => {
  await query.markRead(ben, 0);
  const before = (await query.unreadCount(ben)).unread;
  await feed.post({ kind: "note_shared", actorType: "member", actorId: ben.id, title: "my note" });
  assert.equal((await query.unreadCount(ben)).unread, before, "own post isn't unread");
  await feed.post({ kind: "note_shared", actorType: "member", actorId: ana.id, title: "Ana's note" });
  assert.equal((await query.unreadCount(ben)).unread, before + 1);
  const top = (await query.list(ben)).items[0].id;
  await query.markRead(ben, top);
  assert.equal((await query.unreadCount(ben)).unread, 0);
  assert.equal((await query.list(ben)).items[0].unread, false);
});

test("comments: @member notifies, @agent runs and replies in the thread", async () => {
  const item = await feed.post({ kind: "agent_brief", actorType: "agent", agentId: teamAgent, symbol: "NVDA", title: "Guidance raised", body: { summary: "Revenue guide up 8%." } });
  const calls = [];
  const runner = async (hit) => { calls.push(hit); return { runId: null, text: `Answer from ${hit.agent?.slug || "pif"}` }; };
  const r = await comments.add(ana, item, "@Ben what do you think? @nvda-watch is this priced in? @pif too", { runner });
  assert.deepEqual(r.comment.mentions.members, [ben.id]);
  await new Promise((res) => setTimeout(res, 30)); // the mention notification is sent without waiting
  assert.deepEqual(r.agentRuns.map((a) => a.slug), ["nvda-watch", "pif"]);
  const inbox = await adb.many("SELECT * FROM notifications WHERE memberId = ? AND type = 'mention'", [ben.id]);
  assert.equal(inbox.length, 1);
  assert.match(inbox[0].link, new RegExp(`#/feed/item/${item}`));
  await new Promise((res) => setTimeout(res, 30));
  assert.equal(calls.length, 2);
  assert.match(calls[0].item.title, /Guidance raised/);
  const thread = (await comments.list(ben, item)).comments;
  assert.equal(thread.length, 3);
  assert.deepEqual(thread.slice(1).map((c) => [c.byAgent, c.text]).sort(), [[true, "Answer from nvda-watch"], [true, "Answer from pif"]]);
  assert.equal(thread.find((c) => c.agent?.slug === "nvda-watch").authorName, "NVDA watch");
  assert.equal((await query.get(ben, item)).commentCount, 3);
});

test("comments: no AI access means no agent run, and a failing agent says so", async () => {
  const item = await feed.post({ kind: "agent_brief", actorType: "agent", agentId: teamAgent, title: "x" });
  const r = await comments.add(viv, item, "@nvda-watch hello", { runner: async () => { throw new Error("should not run"); } });
  assert.equal(r.agentRuns.length, 0);
  assert.match(r.notices[0], /AI access/);
  await comments.add(ben, item, "@pif hello", { runner: async () => { throw Object.assign(new Error("budget hit"), { runId: null }); } });
  await new Promise((res) => setTimeout(res, 30));
  assert.match((await comments.list(ben, item)).comments.at(-1).text, /couldn't answer that: budget hit/);
});

test("comments: @private agent is only addressable by its owner; delete rules", async () => {
  assert.equal(mentions.parseAgentMentions("@secret-sauce hi", await mentions.addressableAgents(ben)).length, 0);
  assert.equal(mentions.parseAgentMentions("@secret-sauce hi", await mentions.addressableAgents(ana)).length, 1);
  const item = await feed.post({ kind: "agent_brief", actorType: "agent", agentId: teamAgent, title: "y" });
  const c = (await comments.add(ben, item, "first")).comment;
  await assert.rejects(comments.remove(ana, c.id), /own comments/);
  await comments.remove(admin, c.id);
  assert.equal((await comments.list(ben, item)).comments[0].deleted, true);
  await assert.rejects(comments.add(ben, privAgent && await feed.post({ kind: "agent_brief", actorType: "agent", agentId: privAgent, title: "p" }), "hi"), /isn't there/);
});

test("reactions toggle", async () => {
  const item = await feed.post({ kind: "agent_brief", actorType: "agent", agentId: teamAgent, title: "z" });
  assert.deepEqual(await comments.react(ben, item, "🔥"), [{ emoji: "🔥", count: 1, mine: true }]);
  assert.deepEqual(await comments.react(ana, item, "🔥"), [{ emoji: "🔥", count: 2, mine: true }]);
  assert.deepEqual(await comments.react(ben, item, "🔥"), [{ emoji: "🔥", count: 1, mine: false }]);
  await assert.rejects(comments.react(ben, item, "💩"), /Unknown reaction/);
});

test("share an Ask run: posts once, teammates can read it and ask a follow-up", async () => {
  const { id: runId } = await adb.one("INSERT INTO agent_runs (workflow, memberId, status, output, costUsd) VALUES ('ask_pif', ?, 'done', ?, 0.02) RETURNING id",
    [ana.id, JSON.stringify({ question: "Is MU cheap?", answer: "MU trades at 9x forward earnings.", claims: [{ text: "9x", source_url: "https://x", sourced: true }], followUps: ["vs peers?"] })]);
  const run = await adb.one("SELECT * FROM agent_runs WHERE id = ?", [runId]);
  assert.equal(await share.canRead(ben, run), false, "private before sharing");
  await assert.rejects(share.share(ben, runId), /your own runs/);
  const s = await share.share(ana, runId, { note: "worth a look" });
  assert.equal((await share.share(ana, runId)).itemId, s.itemId, "idempotent");
  const item = await query.get(ben, s.itemId);
  assert.equal(item.kind, "ask_shared");
  assert.match(item.title, /Ana Lyst asked: Is MU cheap\?/);
  assert.equal(item.body.note, "worth a look");
  assert.equal((await adb.one("SELECT shared FROM agent_runs WHERE id = ?", [runId])).shared, 1);
  assert.equal(await share.canRead(ben, await adb.one("SELECT * FROM agent_runs WHERE id = ?", [runId])), true);
  let seen;
  const r = await share.followUp(ben, s.itemId, "And versus SK Hynix?", { runner: async (x) => { seen = x; return { runId: 999, output: { answer: "ok" }, costUsd: 0.01 }; } });
  assert.equal(r.parentRunId, runId);
  assert.match(seen.context, /MU trades at 9x/);
  assert.equal((await share.unshare(ana, runId)).removed, 1);
  assert.equal(await query.get(ben, s.itemId), null);
});

test("follow notifications honour the level and fold bursts", async () => {
  await follows.notifyNew(); // first pass only sets the watermark
  await follows.follow(ben, teamAgent, "inbox");
  await follows.follow(admin, teamAgent, "all");
  await follows.follow(viv, teamAgent, "off");
  await adb.run("DELETE FROM notifications");
  await feed.post({ kind: "agent_brief", actorType: "agent", agentId: teamAgent, symbol: "NVDA", title: "routine" });
  await feed.post({ kind: "agent_alert", actorType: "agent", agentId: teamAgent, symbol: "NVDA", title: "Thesis weakened", importance: "high" });
  await feed.post({ kind: "agent_brief", actorType: "agent", agentId: privAgent, title: "private" });
  await follows.notifyNew();
  const n = async (m) => (await adb.many("SELECT title FROM notifications WHERE memberId = ? AND type = 'agentFollowed'", [m.id])).map((r) => r.title);
  assert.deepEqual(await n(ben), ["NVDA watch: Thesis weakened"], "inbox level: only the important one");
  assert.deepEqual(await n(admin), ["NVDA watch posted 2 times"], "all level: one folded notification");
  assert.deepEqual(await n(viv), []);
  assert.equal(await follows.notifyNew(), 0, "nothing new, nothing sent");
  await assert.rejects(follows.follow(ben, teamAgent, "loud"), /Notify level/);
});

test("evening digest for followed agents: weekdays after 22:00 UTC, once a day", async () => {
  await adb.run("DELETE FROM notifications");
  await adb.run("INSERT INTO feed_cursors (name, lastId) VALUES ('follow_digest', 0) ON CONFLICT (name) DO UPDATE SET lastId = 0");
  const fri = new Date("2026-11-20T23:00:00Z");
  assert.equal(await follows.maybeSendDigest({ now: new Date("2026-11-20T12:00:00Z") }), null);
  const r = await follows.maybeSendDigest({ now: fri });
  assert.ok(r.sent >= 1);
  const ben1 = await adb.one("SELECT title, body FROM notifications WHERE memberId = ? AND type = 'agentFollowed'", [ben.id]);
  assert.match(ben1.title, /Agents you follow/);
  assert.match(ben1.body, /routine/);
  assert.equal(await follows.maybeSendDigest({ now: fri }), null, "only once a day");
});

test("activity hooks post member actions to the feed", async () => {
  const p = { id: 7, symbol: "MU", direction: "buy", title: "Memory upcycle", thesis: "HBM demand." };
  const a = await activity.pitchOpened(p, ana);
  const b = await activity.pitchDecided(p, "approved", admin, { yes: 4, no: 1 });
  const c = await activity.tradeExecuted("transaction.buy", { symbol: "MU", shares: 5, price: 101.5 }, admin);
  const d = await activity.tripwireTripped({ symbol: "MU", note: "stop" }, "Price 80 is below 85.", "price below $85");
  const e = await activity.noteShared({ symbol: "MU", body: "Read the 10-Q.", memberId: ben.id }, ben);
  const items = [];
  for (const id of [a, b, c, d, e]) items.push(await query.get(ben, id));
  assert.deepEqual(items.map((i) => i.kind), ["pitch_opened", "vote_closed", "trade_executed", "tripwire_tripped", "note_shared"]);
  assert.equal(items[1].importance, "high");
  assert.match(items[2].title, /The fund bought 5 MU at \$101.50/);
  assert.equal(await activity.post({ kind: "nope" }), null, "a bad post never throws");
});

test("directory and profile: stats, followers, privacy", async () => {
  await adb.run("INSERT INTO agent_runs (workflow, agentId, status, costUsd) VALUES ('engine', ?, 'done', 0.05)", [teamAgent]);
  const dir = await agentsInfo.directory(ben, { sort: "followed" });
  assert.ok(!dir.agents.some((a) => a.slug === "secret-sauce"));
  assert.equal(dir.agents[0].slug, "nvda-watch", "most followed first");
  assert.ok((await agentsInfo.directory(ana)).agents.some((a) => a.slug === "secret-sauce"));
  const p = await agentsInfo.profile(ben, "nvda-watch");
  assert.equal(p.agent.owner.name, "Ana Lyst");
  assert.deepEqual(p.agent.triggers, ["Weekdays before the open"]);
  assert.equal(p.stats.runs30d, 1);
  assert.ok(p.followers.some((f) => f.id === ben.id));
  assert.equal(p.can.edit, false);
  assert.equal((await agentsInfo.profile(ana, "nvda-watch")).can.edit, true);
  assert.equal(await agentsInfo.profile(ben, "secret-sauce"), null);
  const builtin = await agentsInfo.profile(ben, "ask-pif");
  assert.equal(builtin.agent.kind, "builtin");
});

test("presence: heartbeat, leave and expiry", () => {
  assert.deepEqual(presence.beat(ana, "agent:nvda-watch", { now: 1000 }).map((v) => v.name), ["Ana Lyst"]);
  presence.beat(ben, "agent:nvda-watch", { now: 2000 });
  assert.equal(presence.list("agent:nvda-watch", 3000).length, 2);
  presence.beat(ana, "agent:nvda-watch", { leave: true, now: 3000 });
  assert.deepEqual(presence.list("agent:nvda-watch", 3000).map((v) => v.name), ["Ben Chart"]);
  assert.equal(presence.list("agent:nvda-watch", 2000 + presence.TTL_MS + 1).length, 0);
  assert.equal(presence.valid("<script>"), false);
});

test("presence: tied to a live stream it lasts without heartbeats and ends when the stream closes", () => {
  const events = require("../lib/events");
  const fake = { id: "tab-1", res: { write() {} }, member: ana };
  events._clients.add(fake);
  try {
    presence.beat(ana, "item:7", { clientId: "tab-1", now: 1000 });
    presence.beat(ben, "item:7", { clientId: "not-a-stream", now: 1000 }); // unknown id: heartbeat rules
    const later = 1000 + presence.TTL_MS * 5;
    assert.deepEqual(presence.list("item:7", later).map((v) => v.name), ["Ana Lyst"]);
    presence.beat(ben, "item:7", { clientId: "tab-1", now: later }); // someone else's stream id doesn't count
    assert.equal(presence.list("item:7", later).length, 2);
    presence.dropClient("tab-1", later);
    assert.equal(presence.list("item:7", later).length, 1); // Ben's heartbeat entry is still fresh
    assert.equal(presence.list("item:7", later + presence.TTL_MS + 1).length, 0);
  } finally { events._clients.delete(fake); }
});
