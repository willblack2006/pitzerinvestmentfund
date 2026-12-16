// "Needs you": the one list behind the bell, Today's needs-you area and the Alerts page. Two sources, one count:
// the fund's alerts that need action (/api/alerts) and what waits on this member (/api/needs-you: approvals, votes,
// chat mentions, personal notifications). Alert rows about open votes are dropped here because the member's own
// list of unvoted pitches (`votes`) says it better.
import { api } from "./shared.js";

const kindOrder = { vote: 0, approval: 1, alert: 2, mention: 3 };

// Pure: build the combined view from the two responses (either may be missing if its call failed).
export function combineNeeds(alertsResp, needs) {
  const n = needs || { approvals: [], votes: [], mentions: [], unreadPersonal: 0, staleDays: 7 };
  const items = [];
  for (const v of n.votes || []) items.push({ kind: "vote", id: `vote-${v.id}`, title: `Vote: ${v.direction} ${v.symbol}`, detail: v.title || "Open for voting. Cast your vote on the pitch page.", href: v.link, symbol: v.symbol });
  for (const a of n.approvals || []) items.push({ kind: "approval", id: `approval-${a.id}`, proposalId: a.id, title: a.title, detail: `${a.kindLabel || "Agent proposal"} waiting for approval`, href: a.runId ? `#/agents/runs/${a.runId}` : a.link, approvalsHref: a.link, symbol: a.symbol, ageDays: a.ageDays, stale: !!a.stale, createdAt: a.createdAt });
  for (const a of (alertsResp?.alerts || []).filter((x) => x.level === "action" && x.type !== "vote")) items.push({ kind: "alert", id: `alert-${a.type}-${a.symbol || ""}-${a.title}`, title: a.title, detail: a.detail || "", alert: a, symbol: a.symbol });
  for (const m of n.mentions || []) items.push({ kind: "mention", id: `mention-${m.id}`, title: `${m.by} mentioned you`, detail: m.body, href: m.link });
  items.sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind]);
  const alertCount = items.filter((i) => i.kind === "alert").length;
  return { items, count: items.length + (n.unreadPersonal || 0), alertCount, unreadPersonal: n.unreadPersonal || 0, staleDays: n.staleDays || 7, approvals: (n.approvals || []).length };
}

// "waiting 27 days" for a stale approval ("" when it is recent).
export const staleLabel = (item) => (item.stale ? `waiting ${item.ageDays} days` : "");

let cache = null, cacheAt = 0, pending = null;
export function invalidateNeeds() { cache = null; cacheAt = 0; }

// Cached for 20 seconds so the bell, Today and Alerts opening together make one pair of requests.
export async function loadNeeds({ force = false } = {}) {
  if (!force && cache && Date.now() - cacheAt < 20000) return cache;
  if (pending) return pending;
  pending = (async () => {
    const [a, n] = await Promise.allSettled([api("/api/alerts"), api("/api/needs-you")]);
    if (a.status === "rejected" && n.status === "rejected") throw a.reason;
    cache = combineNeeds(a.status === "fulfilled" ? a.value : null, n.status === "fulfilled" ? n.value : null);
    cache.alertsFailed = a.status === "rejected";
    cacheAt = Date.now();
    return cache;
  })().finally(() => { pending = null; });
  return pending;
}
