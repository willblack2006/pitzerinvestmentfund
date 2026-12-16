// Marker for a metric whose sources disagree. The server picks one value (lib/metrics/canonical.js, with the
// source order documented there); this adds a small "Sources differ" chip whose tooltip lists the other values.
import { esc } from "../shared.js";

const NAMES = { sec: "SEC filings", yahoo: "Yahoo", finnhub: "Finnhub", finviz: "Finviz", computed: "PIF calculation" };

// fmt: number or date string -> text. Returns "" when the sources agree.
export function differMarker(c, fmt = (v) => String(v)) {
  if (!c || !c.disagree || !c.alternates?.length) return "";
  const lines = [`Showing ${NAMES[c.source] || c.source}: ${fmt(c.value)}`, ...c.alternates.map((a) => `${NAMES[a.source] || a.source}: ${fmt(a.value)}${a.stale ? " (date has passed)" : ""}`)];
  const tip = esc(lines.join("; "));
  return ` <span class="badge badge-warn sources-differ" tabindex="0" title="${tip}" aria-label="Sources differ. ${tip}">Sources differ</span>`;
}

// "Source" line for a canonical value, e.g. "Yahoo".
export const sourceName = (c) => (c?.source ? NAMES[c.source] || c.source : "");

// Ownership shares can't pass 100%; sources do report it (double counting, stale share counts). Cap the display
// and let the caller add OVER_100_NOTE. frac: 0.93 = 93%.
export const OVER_100_NOTE = "Sources report over 100% (double counting or stale share count), so totals are shown capped at 100%.";
export const capOwn = (frac) => (Number.isFinite(frac) ? { value: Math.min(frac, 1), capped: frac > 1 } : { value: frac, capped: false });
// Each share is capped at 100%; `over` is true when either was capped or insiders + institutions pass 100%
// (the two overlap in some sources), so the page can show the footnote instead of an impossible total.
export function ownershipPair(insiders, institutions) {
  const a = capOwn(insiders), b = capOwn(institutions);
  const over = a.capped || b.capped || (Number.isFinite(a.value) && Number.isFinite(b.value) && a.value + b.value > 1);
  return { insiders: a.value, institutions: b.value, over };
}
