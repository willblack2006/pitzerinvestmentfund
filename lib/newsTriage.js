// AI news triage: pure helpers for validating the model's per-headline scores and picking
// the top items. The actual AI call lives in lib/sources/openai.js (I/O); this file only
// parses/clamps its response and ranks results, so it's testable without the network.

// `strict`: the model answers by position, so a reply with a different number of rows than headlines cannot be
// mapped back reliably; strict returns null then (the caller leaves those headlines unscored and uncached).
function parseTriageResponse(text, count, { strict = false } = {}) {
  const match = String(text ?? "").match(/\[[\s\S]*\]/);
  if (!match) return null;
  let arr;
  try { arr = JSON.parse(match[0]); } catch { return null; }
  if (!Array.isArray(arr)) return null;
  if (strict && arr.length !== count) return null;
  return Array.from({ length: count }, (_, i) => {
    const row = arr[i] || {};
    const materiality = Math.max(0, Math.min(10, Number(row.materiality) || 0));
    const direction = ["positive", "negative", "neutral"].includes(row.direction) ? row.direction : "neutral";
    return { materiality, direction, reason: String(row.reason || "").slice(0, 200) };
  });
}

// Highest-materiality items first; pure noise (materiality 0) is dropped.
function topItems(scoredHeadlines, n = 5) {
  return [...scoredHeadlines].sort((a, b) => b.materiality - a.materiality).filter((h) => h.materiality > 0).slice(0, n);
}

// Cache key for one headline's score: symbol plus a sha256 of the normalized URL (or headline), so the same
// story scored for one company never leaks to another and distinct headlines can't collide.
function headlineKey(symbol, s) {
  const norm = String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  const hash = require("node:crypto").createHash("sha256").update(norm).digest("hex").slice(0, 32);
  return `${String(symbol || "").toUpperCase().trim()}_${hash}`;
}

module.exports = { parseTriageResponse, topItems, headlineKey };
