// Personal notifications (the inbox). Each one goes to specific members, is stored so it's
// there next time they sign in, and is pushed live to any tab they have open. Members can turn
// off whole types in Account & preferences (pref "notifyOff").
const adb = require("./db");
const events = require("./events");
const { sqlNow } = require("./db/time");

const TYPES = {
  mention: "Mentions in the club chat",
  pitchVoting: "A pitch opens for voting",
  pitchResult: "Results of pitches you wrote or voted on",
  meetingAction: "Action items assigned to you in a club meeting",
  fundTrade: "Trades in the real fund",
  priceAlert: "Your price alerts",
  paperOrder: "Your paper orders filling or being cancelled",
  thirteenF: "New 13F filings from managers the fund follows",
  memberJoined: "Someone joins with the sign-up link (admins)",
  screenAlert: "Stocks entering or leaving saved screens you are watching",
  fieldAlert: "Your field alerts (P/E, price, market cap, volume or daily change crossing a level or moving by a percent)",
  tripwire: "An exit tripwire on a holding trips",
  systemAlert: "The server is returning many errors (admins)",
  fundAlert: "Big moves and new filings on the fund's holdings and watchlist (from stored market data)",
  agentBrief: "Important research agent alerts: big filings, earnings on big holdings, thesis warnings (members with AI access)",
  agentDigest: "Daily research digest: everything else the agents wrote that day (members with AI access)",
  agentFollowed: "Agents you follow: important posts right away, the rest in an evening digest",
  agentRun: "Results from agents you made or follow",
  agentHealth: "An agent keeps failing, runs out of budget or stops firing; the fund nears its AI cap (admins)",
  dataCheck: "Nightly data check results: figures that disagree with SEC filings (admins)",
};
// Housekeeping types only admins can act on: never delivered to anyone else, whoever asks.
const ADMIN_ONLY = new Set(["agentHealth", "systemAlert", "dataCheck"]);
const KEEP = 200; // newest notifications kept per member

const cleanLink = (l) => (/^#\/[\w\-./%=&?]*$/.test(l || "") ? l.slice(0, 300) : "");

async function mutedBy(memberIds, type) {
  if (!memberIds.length) return new Set();
  const rows = await adb.many(`SELECT memberId, value FROM member_prefs WHERE key = 'notifyOff' AND memberId IN (${memberIds.map(() => "?").join(",")})`, memberIds);
  return new Set(rows.filter((r) => { try { return JSON.parse(r.value).includes(type); } catch { return false; } }).map((r) => r.memberId));
}

// memberIds: array of ids, or "all" for every active member. `except` skips one id (the actor).
// `replaceToday: true` folds a burst into one notification: the member's unread notification of
// the same type from today (UTC) is replaced, so the caller sends the running summary each time
// (used for 13F filings, which arrive in bunches during filing season).
async function notify(memberIds, { type, title, body = "", link = "" }, { except = null, replaceToday = false } = {}) {
  if (!TYPES[type]) throw new Error(`Unknown notification type ${type}`);
  let ids = memberIds === "all" ? (await adb.many("SELECT id FROM members WHERE active = 1 AND passwordHash IS NOT NULL")).map((r) => r.id) : [...new Set(memberIds)];
  ids = ids.filter((id) => id !== except);
  if (ADMIN_ONLY.has(type) && ids.length) {
    const admins = new Set((await adb.many(`SELECT id FROM members WHERE isAdmin = 1 AND active = 1 AND id IN (${ids.map(() => "?").join(",")})`, ids)).map((r) => r.id));
    ids = ids.filter((id) => admins.has(id));
  }
  const muted = await mutedBy(ids, type);
  const today = sqlNow().slice(0, 10);
  const sent = [];
  for (const id of ids) {
    if (muted.has(id)) continue;
    let replaces = [];
    if (replaceToday) {
      replaces = (await adb.many("SELECT id FROM notifications WHERE memberId = ? AND type = ? AND readAt IS NULL AND createdAt >= ?", [id, type, today])).map((r) => r.id);
      for (const r of replaces) await adb.run("DELETE FROM notifications WHERE id = ?", [r]);
    }
    const { id: newId } = await adb.one("INSERT INTO notifications (memberId, type, title, body, link) VALUES (?, ?, ?, ?, ?) RETURNING id", [id, type, String(title).slice(0, 200), String(body).slice(0, 500), cleanLink(link)]);
    await adb.run("DELETE FROM notifications WHERE memberId = ? AND id NOT IN (SELECT id FROM notifications WHERE memberId = ? ORDER BY id DESC LIMIT ?)", [id, id, KEEP]);
    const row = await adb.one("SELECT * FROM notifications WHERE id = ?", [newId]);
    events.publish("notify", replaces.length ? { ...row, replaces } : row, { membersOnly: true, to: [id] });
    sent.push(id);
  }
  return sent;
}

// One notification per member per day for a group (same type and link): the first call sends it, later calls the same day
// update its title and body (a running count) instead of adding another. An update does not re-mark it unread.
async function notifyGrouped(memberIds, { type, title, body = "", link = "" }, opts = {}) {
  const ids = memberIds === "all" ? "all" : [...new Set(memberIds)];
  const today = sqlNow().slice(0, 10);
  const fresh = [];
  const list = ids === "all" ? (await adb.many("SELECT id FROM members WHERE active = 1 AND passwordHash IS NOT NULL")).map((r) => r.id) : ids;
  for (const id of list) {
    const hit = await adb.one("SELECT id FROM notifications WHERE memberId = ? AND type = ? AND link = ? AND createdAt >= ? ORDER BY id DESC LIMIT 1", [id, type, cleanLink(link), today]);
    if (hit) await adb.run("UPDATE notifications SET title = ?, body = ? WHERE id = ?", [String(title).slice(0, 200), String(body).slice(0, 500), hit.id]);
    else fresh.push(id);
  }
  return fresh.length ? notify(fresh, { type, title, body, link }, opts) : [];
}

module.exports = { notify, notifyGrouped, TYPES, ADMIN_ONLY };
