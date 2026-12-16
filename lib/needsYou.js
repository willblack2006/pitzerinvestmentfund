// "Needs you": what is waiting on one member right now, outside the fund-wide Alerts list.
// One source for the bell, Today's needs-you area and the Alerts page header, so the three never disagree.
//   approvals: agent proposals waiting for a decision (weekly memos, thesis changes). Only for members who can
//              approve them (AI access or admin), the same rule as the Approvals tab.
//   votes:     pitches open for voting that this member has not voted on (their own pitches are included in
//              Today's old list, so they are here too).
//   mentions:  club chat messages that mention the member since they last read the chat.
//   unreadPersonal: unread notifications of types that have no list of their own above or in Alerts. Agent digests,
//              13F summaries, fund-alert roundups and trips already shown in Alerts are not counted: the bell used to
//              read "191" because every one of them was.
const adb = require("./db");
const proposals = require("./agents/proposals");

const STALE_DAYS = 7;
// Notification types that are about this member personally and show up nowhere else in the needs-you list.
const PERSONAL_TYPES = ["pitchResult", "meetingAction", "paperOrder", "fieldAlert", "memberJoined"];

const parseUtc = (s) => Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(String(s)) ? String(s) : `${String(s).replace(" ", "T")}Z`);
const ageDays = (createdAt, now = Date.now()) => {
  const t = parseUtc(createdAt);
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 864e5)) : 0;
};

function approvalItem(p, now = Date.now()) {
  const age = ageDays(p.createdAt, now);
  return {
    id: p.id, kind: p.kind, kindLabel: p.kindLabel, title: p.title, symbol: p.symbol || null, runId: p.runId || null,
    createdAt: p.createdAt, ageDays: age, stale: age > STALE_DAYS,
    link: "#/agents/approvals",
  };
}

async function forMember(member, { now = Date.now() } = {}) {
  const canApprove = !!(member.canUseAi || member.isAdmin);
  const approvals = canApprove ? (await proposals.list({ status: "pending", limit: 50 })).map((p) => approvalItem(p, now)) : [];
  // Oldest first: the one that has waited longest is the one to do first.
  approvals.sort((a, b) => b.ageDays - a.ageDays || a.id - b.id);

  const votes = (await adb.many(`SELECT p.id, p.symbol, p.direction, p.title FROM pitches p
    WHERE p.status = 'voting' AND NOT EXISTS (SELECT 1 FROM votes v WHERE v.pitchId = p.id AND v.memberId = ?) ORDER BY p.id DESC LIMIT 20`, [member.id]))
    .map((p) => ({ id: p.id, symbol: p.symbol, direction: p.direction, title: p.title || "", link: `#/pitches/${p.id}` }));

  const lastRead = (await adb.one("SELECT lastReadId FROM chat_reads WHERE memberId = ?", [member.id]))?.lastReadId || 0;
  const mentions = (await adb.many(`SELECT c.id, c.body, c.createdAt, m.name AS by FROM chat_messages c JOIN members m ON m.id = c.memberId
    WHERE c.id > ? AND c.deletedAt IS NULL AND (',' || replace(replace(c.mentions, '[', ''), ']', '') || ',') LIKE ? ORDER BY c.id DESC LIMIT 10`, [lastRead, `%,${member.id},%`]))
    .map((x) => ({ id: x.id, by: x.by, body: String(x.body).slice(0, 140), createdAt: x.createdAt, link: "#/chat" }));

  const types = PERSONAL_TYPES.filter((t) => t !== "memberJoined" || member.isAdmin);
  const unreadPersonal = Number((await adb.one(`SELECT COUNT(*) AS c FROM notifications WHERE memberId = ? AND readAt IS NULL AND type IN (${types.map(() => "?").join(",")})`, [member.id, ...types]))?.c) || 0;

  return {
    approvals, votes, mentions, unreadPersonal,
    counts: { approvals: approvals.length, staleApprovals: approvals.filter((a) => a.stale).length, votes: votes.length, mentions: mentions.length },
    // What the bell adds to the fund's own "needs action" alerts (those come from /api/alerts, minus its vote rows, which are `votes` here).
    total: approvals.length + votes.length + mentions.length + unreadPersonal,
    staleDays: STALE_DAYS,
  };
}

module.exports = { forMember, approvalItem, ageDays, STALE_DAYS, PERSONAL_TYPES };
