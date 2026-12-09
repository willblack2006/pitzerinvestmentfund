// Pure helpers for the Holdings page (no DOM, so node tests can import this file).
export const CHIPS = [["winners", "Winners"], ["losers", "Losers"], ["overcap", "Over cap"], ["stale", "Stale price"], ["lowbasis", "Low basis"]];

// Does one holding (with the derived gain/gainPct/weight/live fields) match a quick filter chip?
export function chipMatch(chip, r, { cap = null } = {}) {
  switch (chip) {
    case "winners": return r.gain != null && r.gain > 0;
    case "losers": return r.gain != null && r.gain < 0;
    case "overcap": return cap != null && r.weight != null && Math.round(r.weight * 10) / 10 > cap;
    case "stale": return r.lastPrice != null && r.live === false;
    case "lowbasis": { const p = r.totalCost ? ((r.marketValue - r.totalCost) / r.totalCost) * 100 : null; return p != null && p > 500; }
    default: return true;
  }
}
export const chipCounts = (rows, opts) => Object.fromEntries(CHIPS.map(([k]) => [k, rows.filter((r) => chipMatch(k, r, opts)).length]));

// "since ..." wording for the gains period shown in the header.
export function sinceText(period, starts = {}, label = "today") {
  if (period === "all") return "since purchase (against cost basis)";
  if (period === "1d") return label === "today" ? "since yesterday's close" : "since the prior close";
  return starts[period] ? `since the ${starts[period]} close` : "since the start of the period";
}

// Inspector "lot view": no lots are stored, so show how the average cost comes about.
export function costBasisNote(r) {
  const usd = (n) => `$${Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (!r.shares || !r.totalCost) return null;
  const avg = r.totalCost / r.shares;
  const gainPct = ((r.marketValue - r.totalCost) / r.totalCost) * 100;
  return { text: `How computed: total cost ${usd(r.totalCost)} / shares ${Number(r.shares).toLocaleString("en-US", { maximumFractionDigits: 4 })} = ${usd(avg)} avg`, lowBasis: gainPct > 500 };
}

// Next/previous symbol in the shown order (wraps). dir = 1 or -1.
export function stepSymbol(symbols, current, dir) {
  if (!symbols.length) return null;
  const i = symbols.indexOf(current);
  if (i < 0) return symbols[dir > 0 ? 0 : symbols.length - 1];
  return symbols[(i + dir + symbols.length) % symbols.length];
}
