// Shared plumbing for the team feed (WS7): makes sure the feed's own tables and columns exist,
// and reaches WS1's platform modules through guarded requires so the feed degrades instead of
// crashing if one of them is missing.
const { hasTable, hasColumn } = require("../db/introspect");

let ready = false;

// True when the platform tables (WS1) and the feed's own (lib/schema/feed.js) are there.
async function ensure() {
  if (ready) return true;
  ready = (await hasTable("feed_items")) && (await hasTable("feed_reads")) && (await hasColumn("feed_comments", "deletedAt"));
  return ready;
}

// Optional modules from other workstreams (WS1 platform, WS2 engine). null when not present;
// a module that exists but throws while loading still throws.
function optional(rel) {
  let resolved;
  try { resolved = require.resolve(rel); } catch { return null; }
  return require(resolved);
}
const platform = (name) => optional(`../platform/${name}`);

const runsHas = async (col) => { try { return await hasColumn("agent_runs", col); } catch { return false; } };

module.exports = { ensure, platform, optional, hasTable, hasColumn, runsHas };
