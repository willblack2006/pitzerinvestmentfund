// FD-23 data trust badges. A badge says fresh / stale / missing for a source, with its name and as-of time in the
// tooltip and the text. Items come from GET /api/trust (lib/trust.js). Pure string builders, so node can import them.
import { esc } from "../shared.js";
import { fmtAsOf } from "./states.js";

export const STATE_LABEL = { fresh: "Fresh", stale: "Stale", missing: "No data" };
const TONE = { fresh: "badge-owned", stale: "badge-warn", missing: "badge-danger" };

// One badge. `compact` drops the source name from the visible text.
export function trustBadge(item, { compact = false } = {}) {
  if (!item) return "";
  const when = fmtAsOf(item.asOf);
  const tip = `${item.label}: ${item.source}${when ? `, as of ${when}` : ", date unavailable"}${item.detail ? `. ${item.detail}` : ""}`;
  const text = compact ? STATE_LABEL[item.state] || item.state : `${esc(item.source)} · ${when ? esc(when) : "date unavailable"} · ${STATE_LABEL[item.state] || item.state}`;
  return `<span class="badge trust-badge ${TONE[item.state] || ""}" data-trust="${esc(item.key)}" data-state="${esc(item.state)}" title="${esc(tip)}">${compact ? STATE_LABEL[item.state] || esc(item.state) : text}</span>`;
}

// A strip of badges for the named keys: "Prices Fresh · Valuation multiples Stale".
export function trustStrip(items, keys) {
  const picked = keys.map((k) => items.find((i) => i.key === k)).filter(Boolean);
  if (!picked.length) return "";
  return `<p class="trust-strip small" aria-label="Data freshness">${picked.map((i) => `<span class="trust-item"><span class="muted">${esc(i.label)}</span> ${trustBadge(i, { compact: true })}</span>`).join(" ")}
    <a class="small" href="#/data-trust">Sources and dates</a></p>`;
}

let memo = { at: 0, p: null };
export async function loadTrust(api, { maxAgeMs = 30000 } = {}) {
  if (memo.p && Date.now() - memo.at < maxAgeMs) return memo.p;
  memo = { at: Date.now(), p: api("/api/trust").then((r) => r.items || []).catch(() => { memo = { at: 0, p: null }; return []; }) };
  return memo.p;
}

// Fills `target` with a strip for `keys`. Silent when the check fails (the page's own source line still shows).
export async function mountTrustStrip(target, api, keys) {
  if (!target) return;
  const items = await loadTrust(api);
  target.innerHTML = trustStrip(items, keys);
}
