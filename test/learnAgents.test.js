// "Set up your first agent" lesson: its three milestones come from the agent platform tables
// (lib/schema/platform.js). Before those tables exist the milestones read false instead of
// crashing; once they exist, each one turns true from the member's own rows.
require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert/strict");
const adb = require("../lib/db");
const { hasTable } = require("../lib/db/introspect");
const { learnProgress } = require("../lib/learnProgress");

test("agent milestones are false (not an error) for a member with no agent activity", async () => {
  const p = (await learnProgress(999999));
  assert.equal(p.agentCreated, false);
  assert.equal(p.agentFollowed, false);
  assert.equal(p.feedComment, false);
});

test("agent milestones follow the member's own agent rows", async () => {
  if (!(await hasTable("agents"))) return; // agent platform tables not on this branch yet
  const add = async (name) => (await adb.one("INSERT INTO members (name, pinHash) VALUES (?, 'x') RETURNING id", [name])).id;
  const ana = await add("LearnAna"), ben = await add("LearnBen");
  const agent = async (slug, ownerId) => (await adb.one("INSERT INTO agents (slug, name, kind, workflow, ownerId) VALUES (?, ?, 'custom', 'engine', ?) RETURNING id", [slug, slug, ownerId])).id;
  const own = await agent("learn-ana-own", ana);
  const bens = await agent("learn-ben-own", ben);
  assert.equal((await learnProgress(ana)).agentCreated, true);
  // Following your own agent doesn't count: the step is about using a teammate's.
  await adb.run("INSERT INTO agent_follows (agentId, memberId) VALUES (?, ?)", [own, ana]);
  assert.equal((await learnProgress(ana)).agentFollowed, false);
  await adb.run("INSERT INTO agent_follows (agentId, memberId) VALUES (?, ?)", [bens, ana]);
  assert.equal((await learnProgress(ana)).agentFollowed, true);
  const item = (await adb.one("INSERT INTO feed_items (kind, actorType, title) VALUES ('agent_brief', 'agent', 'x') RETURNING id")).id;
  await adb.run("INSERT INTO feed_comments (itemId, memberId, text) VALUES (?, ?, ?)", [item, ana, "Good catch on the margin line."]);
  assert.equal((await learnProgress(ana)).feedComment, true);
  assert.equal((await learnProgress(ben)).feedComment, false);
});
