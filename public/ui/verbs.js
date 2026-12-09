// Command palette verbs and recents (PR-14 X3, M3). Pure: no DOM or storage at import time.
const SYM = /^[A-Za-z][A-Za-z0-9.\-^=]{0,9}$/;
const sym = (s) => String(s || "").toUpperCase().replace(/^\$/, "").replace(/[./](?=[A-Z]$)/, "-");
const enc = encodeURIComponent;

// "add NVDA to Growth", "record trade NVDA", "pitch NVDA", "alert NVDA 900", "compare NVDA AMD".
// Returns { verb, label, group, trade?, href?, symbol?, list?, symbols? } or null. A partial command
// ("add NVDA to gr") still returns the action; `lists` (names) narrows the list to the best match.
export function parseVerb(input, lists = []) {
  const q = String(input || "").trim().replace(/\s+/g, " ");
  let m;
  if ((m = q.match(/^add\s+\$?([A-Za-z][A-Za-z0-9.\-^=]{0,9})(?:\s+to\s+(.*))?$/i))) {
    const symbol = sym(m[1]);
    const want = (m[2] || "").trim().toLowerCase();
    const named = want ? lists.filter((n) => n.toLowerCase().includes(want)) : [];
    const exact = named.find((n) => n.toLowerCase() === want) || named[0];
    if (want && !exact) return null;
    return { verb: "add", group: "Actions", symbol, list: exact || null, label: exact ? `Add ${symbol} to ${exact}` : `Add ${symbol} to a list…`, listsFor: symbol };
  }
  if ((m = q.match(/^(?:record\s+trade|trade|buy|sell)\s+\$?([A-Za-z][A-Za-z0-9.\-^=]{0,9})$/i))) {
    const symbol = sym(m[1]);
    return { verb: "trade", group: "Actions", trade: true, symbol, label: `Record trade ${symbol}`, href: `#/transactions?symbol=${enc(symbol)}` };
  }
  if ((m = q.match(/^(?:pitch|start\s+pitch|new\s+pitch)\s+\$?([A-Za-z][A-Za-z0-9.\-^=]{0,9})$/i))) {
    const symbol = sym(m[1]);
    return { verb: "pitch", group: "Actions", symbol, label: `Start a pitch for ${symbol}`, href: `#/pitches/new/${enc(symbol)}` };
  }
  if ((m = q.match(/^(?:alert|set\s+alert)\s+\$?([A-Za-z][A-Za-z0-9.\-^=]{0,9})(?:\s+\$?([0-9.]+))?$/i))) {
    const symbol = sym(m[1]);
    return { verb: "alert", group: "Actions", symbol, label: `Set a price alert on ${symbol}`, href: `#/research/${enc(symbol)}/thesis${m[2] ? `?price=${enc(m[2])}` : ""}` };
  }
  if ((m = q.match(/^(?:compare|vs)\s+(.+)$/i))) {
    const symbols = [...new Set(m[1].split(/[\s,]+/).filter((t) => !/^(vs\.?|and|with)$/i.test(t) && SYM.test(t)).map(sym))].slice(0, 5);
    if (symbols.length >= 2) return { verb: "compare", group: "Actions", symbols, label: `Compare ${symbols.join(" vs ")}`, href: `#/compare/${symbols.map(enc).join(",")}` };
    if (symbols.length === 1) return { verb: "compare", group: "Actions", symbols, label: `Compare ${symbols[0]} with…`, href: `#/compare/${enc(symbols[0])}` };
  }
  return null;
}

export const RECENTS_KEY = "pif.recents";
export const RECENTS_MAX = 8;

// Newest first, no duplicates (by href), at most `max`.
export function addRecent(list, entry, max = RECENTS_MAX) {
  if (!entry || !entry.href) return list || [];
  return [entry, ...(list || []).filter((r) => r.href !== entry.href)].slice(0, max);
}

// A recents entry for a hash, or null for pages not worth remembering (the home page, sign-in).
export function recentFor(hash, title = "") {
  const h = String(hash || "").split("?")[0];
  let m;
  if ((m = h.match(/^#\/research\/([^/]+)/))) {
    const s = decodeURIComponent(m[1]).toUpperCase();
    return { href: `#/research/${m[1]}`, label: s, hint: "Research", kind: "ticker" };
  }
  if (!/^#\/[a-z]/i.test(h) || /^#\/(login|signin|404)/i.test(h)) return null;
  const label = String(title || "").trim() || h.slice(2).split("/").filter(Boolean).slice(0, 2).join(" ");
  return label ? { href: h, label, hint: "Page", kind: "page" } : null;
}

export function readRecents(storage) {
  try { const v = JSON.parse(storage.getItem(RECENTS_KEY) || "[]"); return Array.isArray(v) ? v.filter((r) => r && typeof r.href === "string" && typeof r.label === "string").slice(0, RECENTS_MAX) : []; } catch { return []; }
}
export function writeRecents(storage, list) { try { storage.setItem(RECENTS_KEY, JSON.stringify(list.slice(0, RECENTS_MAX))); } catch { /* private mode */ } }
