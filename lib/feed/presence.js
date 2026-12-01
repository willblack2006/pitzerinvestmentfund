// Who is looking at what (WS7): "Ana and Ben are viewing" on an agent profile or a feed thread.
// In memory only (Render runs one instance). A page says once what it is viewing, tied to its
// live-updates stream (clientId from /api/events "hello"); the entry lasts until the page leaves
// or that stream closes, so no heartbeat is needed. A page without a stream (no clientId) falls
// back to heartbeats: its entry drops after 70s without one. Changes go out live as feed.presence.
const events = require("../events");

const TTL_MS = 70e3;
const TARGET = /^(agent|item|feed):[\w.-]{1,64}$/;
const viewers = new Map(); // target -> Map(memberId -> { name, at, clients: Set<clientId> })

const valid = (t) => TARGET.test(String(t || ""));

function list(target, now = Date.now()) {
  const m = viewers.get(target);
  if (!m) return [];
  for (const [id, v] of m) if (!v.clients.size && now - v.at > TTL_MS) m.delete(id);
  if (!m.size) viewers.delete(target);
  return [...(viewers.get(target)?.entries() || [])].map(([id, v]) => ({ id, name: v.name }));
}

function announce(target, now = Date.now()) {
  events.publish("feed.presence", { target, viewers: list(target, now) }, { membersOnly: true });
}

const key = (target, now) => list(target, now).map((v) => v.id).sort().join(",");

// Viewing (leave = false) or leaving (leave = true). Returns the current viewers.
function beat(member, target, { leave = false, clientId = null, now = Date.now() } = {}) {
  if (!valid(target)) return [];
  const before = key(target, now);
  const live = clientId && events.hasClient(clientId, member.id) ? clientId : null;
  if (leave) {
    const v = viewers.get(target)?.get(member.id);
    if (v && live) v.clients.delete(live);
    if (v && (!live || !v.clients.size)) viewers.get(target).delete(member.id);
  } else {
    if (!viewers.has(target)) viewers.set(target, new Map());
    const m = viewers.get(target);
    const v = m.get(member.id) || { name: member.name, at: now, clients: new Set() };
    v.at = now;
    if (live) v.clients.add(live);
    m.set(member.id, v);
  }
  const after = list(target, now);
  if (after.map((v) => v.id).sort().join(",") !== before) announce(target, now);
  return after;
}

// A live stream closed: that tab isn't viewing anything any more.
function dropClient(clientId, now = Date.now()) {
  for (const [target, m] of viewers) {
    const before = key(target, now);
    for (const [id, v] of m) if (v.clients.delete(clientId) && !v.clients.size) m.delete(id);
    if (key(target, now) !== before) announce(target, now);
  }
}
events.onClientClose((clientId) => dropClient(clientId));

// Drops expired heartbeat-only entries and announces the targets that changed (every 30s).
function sweep(now = Date.now()) {
  for (const target of [...viewers.keys()]) {
    const n = viewers.get(target).size;
    if (list(target, now).length !== n) announce(target, now);
  }
}
const timer = setInterval(sweep, 30e3);
timer.unref?.();

module.exports = { beat, list, sweep, valid, dropClient, TTL_MS, _viewers: viewers };
