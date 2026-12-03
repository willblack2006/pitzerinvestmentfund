// Agent output goes only to members with AI access (admins always have it).
const adb = require("../db");
const { notify } = require("../notify");

async function aiMemberIds() {
  return (await adb.many("SELECT id FROM members WHERE active = 1 AND passwordHash IS NOT NULL AND (canUseAi = 1 OR isAdmin = 1)")).map((r) => r.id);
}

async function notifyAiMembers(n, opts) {
  const ids = await aiMemberIds();
  return ids.length ? await notify(ids, n, opts) : [];
}

module.exports = { aiMemberIds, notifyAiMembers };
