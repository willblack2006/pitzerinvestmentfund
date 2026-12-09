// One state kit for pages: sign-in, outage, empty, not found, "Source: X, as of Y".
// Pure string builders (no DOM at import time), so they are testable in node.
import { esc, safeUrl, emptyState, errorState } from "../shared.js";

// "2026-12-09" or an ISO timestamp -> "Dec 9, 2026" (date) or "Dec 9, 2026, 4:05 PM" (time present).
export function fmtAsOf(v) {
  if (!v) return "";
  const s = String(v);
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T12:00:00Z` : s);
  if (Number.isNaN(d.getTime())) return s;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(s);
  const opts = dateOnly ? { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" } : { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
  return d.toLocaleString("en-US", opts);
}

// "Source: Finviz, as of Dec 9, 2026". Missing source or date is left out, never invented.
// links is [{ label, href }] shown after it.
export function sourceLine(source, asOf, { links = [], note = "" } = {}) {
  const when = fmtAsOf(asOf);
  const head = [source ? `Source: ${esc(source)}` : "", when ? `as of ${esc(when)}` : source ? "as of date unavailable" : ""].filter(Boolean).join(", ");
  const l = links.filter((x) => x?.href).map((x) => `<a href="${safeUrl(x.href)}" target="_blank" rel="noopener noreferrer">${esc(x.label)}</a>`).join(" · ");
  const parts = [head, note ? esc(note) : "", l].filter(Boolean);
  return parts.length ? `<p class="source-line muted">${parts.join(" · ")}</p>` : "";
}

export function requireSignIn(what = "this page") {
  return emptyState({ title: "Sign in to see " + what, body: "This page is for members.", action: { label: "Sign in", href: "#/" } });
}

// The data source failed (not "no data"). retryId pairs with bindRetry(container, retryId, fn).
export function outage(source, { retryId, detail } = {}) {
  return errorState({
    title: `${source || "The data source"} is unreachable right now`,
    detail: detail || "This is a data-source problem, not a problem with your input. Try again in a moment.",
    retryId,
  });
}

export function empty(message, opts = {}) {
  return emptyState({ title: message, body: opts.body, action: opts.action });
}

export function notFound(message, back) {
  return emptyState({ title: message, action: back ? { label: back.label || "Go back", href: back.href } : undefined });
}

// "Not available" in place of a zero or "none found" when every input was empty.
export function notAvailable(reason = "") {
  return `<span class="not-available" title="${esc(reason)}">Not available</span>`;
}

// Everything empty means "no data", not "nothing passed".
export const allEmpty = (rows, has) => Array.isArray(rows) && rows.length > 0 && rows.every((r) => !has(r));

// Replace skeleton content with a fallback if loading takes longer than ms. Returns cancel().
export function skeletonTimeout(container, fallbackHtml, ms = 10000, { isCurrent = () => true, stillLoading = () => !!container.querySelector(".skeleton") } = {}) {
  const t = setTimeout(() => { if (isCurrent() && stillLoading()) container.innerHTML = fallbackHtml; }, ms);
  return () => clearTimeout(t);
}

// The server answered from its saved copy because the live figures were slow (stale: true, staleAsOf).
export function staleLine(resp) {
  if (!resp || !resp.stale) return "";
  const when = fmtAsOf(resp.staleAsOf);
  return `<p class="source-line stale-line muted" role="status">Showing saved figures${when ? ` from ${esc(when)}` : ""}, refreshing.</p>`;
}
