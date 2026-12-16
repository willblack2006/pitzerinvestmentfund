// Pure helpers for the ticker search box (public/tickerPicker.js): rank rows against what is typed,
// so the dropdown always matches the text in the box (even before the server answers) and Enter
// opens the top visible row. Rows are { symbol, name?, owned?, watching? }.
const clean = (s) => String(s || "").trim().toUpperCase();
const squash = (s) => clean(s).replace(/[^A-Z0-9]/g, "");

// 0 = no match. Exact ticker beats ticker prefix beats company-name prefix beats a word or substring match.
export function matchRank(q, row) {
  const t = clean(q);
  if (!t) return 0;
  const sym = clean(row.symbol);
  const name = clean(row.name);
  if (sym === t || squash(sym) === squash(t) && squash(t)) return 100;
  if (sym.startsWith(t)) return 80 - Math.min(20, sym.length - t.length);
  if (name && name.startsWith(t)) return 60;
  if (name && name.split(/[^A-Z0-9]+/).some((w) => w.startsWith(t))) return 50;
  if (sym.includes(t)) return 30;
  if (name && name.includes(t)) return 20;
  return 0;
}

// Keeps rows that match, best first (ties: fund names first, then the input order). Duplicate symbols collapse.
export function rankRows(q, rows, limit = 8) {
  const seen = new Map();
  rows.forEach((r, i) => {
    if (!r?.symbol) return;
    const k = clean(r.symbol);
    const prev = seen.get(k);
    if (prev) { if (!prev.row.name && r.name) prev.row = { ...prev.row, name: r.name }; return; }
    seen.set(k, { row: r, i });
  });
  const scored = [...seen.values()].map(({ row, i }) => ({ row, i, score: matchRank(q, row) })).filter((x) => x.score > 0);
  scored.sort((a, b) => (b.score - a.score) || ((b.row.owned ? 2 : b.row.watching ? 1 : 0) - (a.row.owned ? 2 : a.row.watching ? 1 : 0)) || (a.i - b.i));
  return scored.slice(0, limit).map((x) => x.row);
}

// Where Enter / a pick goes: Overview unless the caller names a tab.
export const researchHref = (symbol, tab = "overview") => `#/research/${encodeURIComponent(clean(symbol))}${tab && tab !== "overview" ? `/${tab}` : "/overview"}`;
