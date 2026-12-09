// Pure helpers for the Today page (no DOM).

// Evidence behind one briefing line: snapshot rows and portfolio movers the line mentions.
export function evidenceFor(line, snapshot = [], portfolio = null) {
  const t = String(line || "").toLowerCase();
  const out = [];
  for (const r of snapshot || []) {
    const hit = (r.label && t.includes(String(r.label).toLowerCase())) || (r.symbol && !String(r.symbol).startsWith("^") && new RegExp(`\\b${String(r.symbol).toLowerCase().replace(/[^a-z0-9]/g, "")}\\b`).test(t));
    if (hit) out.push({ kind: "market", label: r.label || r.symbol, symbol: r.symbol, changePct: r.changePct, price: r.price });
  }
  for (const r of [...(portfolio?.best || []), ...(portfolio?.worst || [])]) {
    if (new RegExp(`\\b${String(r.symbol).toLowerCase().replace(/[^a-z0-9.]/g, "")}\\b`).test(t) && !out.some((o) => o.symbol === r.symbol)) out.push({ kind: "holding", label: r.symbol, symbol: r.symbol, changePct: r.changePct });
  }
  return out;
}

// Next or previous captured edition. `editions` is newest day first, each { date, slots:[{key,status}] }.
// dir -1 = earlier, +1 = later. Returns { date, slot } or null at the ends.
export function stepEdition(editions, cur, dir) {
  const flat = [];
  for (const d of [...editions].reverse()) for (const s of d.slots || []) if (s.status === "ready") flat.push({ date: d.date, slot: s.key });
  const i = flat.findIndex((e) => e.date === cur.date && e.slot === cur.slot);
  if (i < 0) return flat.at(dir > 0 ? 0 : -1) || null;
  return flat[i + dir] || null;
}

// Pull-to-refresh: true when a downward drag from the top is long enough.
export const pulledEnough = (startY, endY, scrollTop = 0, threshold = 80) => scrollTop <= 0 && endY - startY >= threshold;
