// Presence ("Ana is here") without heartbeats: a page says once what it's viewing, tied to this
// tab's live-updates stream (clientId from the /api/events "hello"). The server drops the entry
// when the page leaves or the stream closes. If the stream reconnects (new clientId), every open
// target is re-sent. Only when there is no stream at all does it fall back to a 30s heartbeat.
import { api } from "./shared.js";

const active = new Map(); // target -> onViewers(viewers)
let fallback = null;

const clientId = () => window.__pifLiveClientId || null;

function send(target, leave = false) {
  return api("/api/feed/presence", { method: "POST", body: JSON.stringify({ target, clientId: clientId(), ...(leave ? { leave: true } : {}) }) })
    .then((r) => { if (!leave) active.get(target)?.(r.viewers); })
    .catch(() => {});
}

function syncFallback() {
  const need = active.size && !clientId();
  if (need && !fallback) fallback = setInterval(() => { for (const t of active.keys()) send(t); }, 30e3);
  if (!need && fallback) { clearInterval(fallback); fallback = null; }
}

window.addEventListener("pif:live", (e) => {
  if (e.detail?.type !== "hello") return;
  for (const t of active.keys()) send(t); // new stream: re-attach
  syncFallback();
});

// Starts showing presence for `target`; returns a function that stops it.
export function watchPresence(target, onViewers) {
  active.set(target, onViewers);
  send(target);
  syncFallback();
  return () => {
    if (!active.delete(target)) return;
    send(target, true);
    syncFallback();
  };
}
