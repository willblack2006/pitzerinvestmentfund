// What a member has actually done in the app, for the "Start here" learning path. Nothing is
// self-reported: each milestone is read from the member's own rows, so the checklist can't
// drift from what they did. Read-only; no notifications.
const adb = require("./db");

const has = async (sql, ...args) => !!(await adb.one(sql, args));
// For the agent platform tables (lib/schema/platform.js): false, not a crash, on a database
// where they don't exist yet.
const hasIfTable = async (sql, ...args) => {
  try { return await has(sql, ...args); } catch (e) { if (/no such (table|column)|does not exist/i.test(e.message)) return false; throw e; }
};

async function learnProgress(memberId) {
  return {
    watchlist: await has("SELECT 1 FROM watchlist_items WHERE addedBy = ? LIMIT 1", memberId)
      || await has("SELECT 1 FROM member_prefs WHERE memberId = ? AND key = 'myTickers' AND value NOT IN ('[]','') LIMIT 1", memberId)
      || await has("SELECT 1 FROM watchlists w JOIN watchlist_items i ON i.listId = w.id WHERE w.ownerId = ? LIMIT 1", memberId),
    note: await has("SELECT 1 FROM notes WHERE memberId = ? AND length(trim(body)) > 0 LIMIT 1", memberId),
    paperTrade: await has("SELECT 1 FROM paper_trades WHERE memberId = ? AND status IN ('filled','pending') LIMIT 1", memberId),
    // A buy with a reason and at least a target or a stop: a call that can be proven wrong.
    paperThesis: await has(`SELECT 1 FROM paper_trades WHERE memberId = ? AND type = 'buy' AND status IN ('filled','pending')
      AND length(trim(reason)) >= 20 AND (targetPrice IS NOT NULL OR stopPrice IS NOT NULL) LIMIT 1`, memberId),
    pitch: await has("SELECT 1 FROM pitches WHERE authorId = ? LIMIT 1", memberId),
    vote: await has("SELECT 1 FROM votes WHERE memberId = ? LIMIT 1", memberId),
    agentCreated: await hasIfTable("SELECT 1 FROM agents WHERE ownerId = ? AND kind = 'custom' LIMIT 1", memberId),
    agentFollowed: await hasIfTable("SELECT 1 FROM agent_follows f JOIN agents a ON a.id = f.agentId WHERE f.memberId = ? AND (a.ownerId IS NULL OR a.ownerId != ?) LIMIT 1", memberId, memberId),
    feedComment: await hasIfTable("SELECT 1 FROM feed_comments WHERE memberId = ? AND length(trim(text)) > 0 LIMIT 1", memberId),
  };
}

module.exports = { learnProgress };
