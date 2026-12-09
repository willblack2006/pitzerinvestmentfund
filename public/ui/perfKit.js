// Pure helpers for the Performance page: date-range math and plain-language readings.
export const RANGES = [["1m", "1M"], ["3m", "3M"], ["ytd", "YTD"], ["1y", "1Y"], ["all", "All"]];

const iso = (d) => d.toISOString().slice(0, 10);
// Start date (YYYY-MM-DD) for a named range ending at `last` (YYYY-MM-DD); null = from the start.
export function rangeStart(range, last) {
  if (!last || range === "all" || !range) return null;
  const d = new Date(`${last}T00:00:00Z`);
  if (range === "ytd") return `${d.getUTCFullYear()}-01-01`;
  const months = { "1m": 1, "3m": 3, "1y": 12 }[range];
  if (!months) return null;
  d.setUTCMonth(d.getUTCMonth() - months);
  return iso(d);
}
// Resolve view state { range, from, to } to bounds; custom from/to beat the named range.
export function resolveRange({ range = "all", from = "", to = "" } = {}, last) {
  const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "");
  if (ok(from) || ok(to)) return { from: ok(from) ? from : null, to: ok(to) ? to : null, custom: true };
  return { from: rangeStart(range, last), to: null, custom: false };
}
// Slice parallel arrays by date and rebase each series to `base` at the first kept point.
export function sliceRebased(dates, seriesList, { from = null, to = null } = {}, base = 100) {
  const keep = [];
  dates.forEach((d, i) => { if ((!from || d >= from) && (!to || d <= to)) keep.push(i); });
  const out = seriesList.map((s) => {
    const first = keep.length ? s[keep[0]] : null;
    return keep.map((i) => (Number.isFinite(s[i]) && Number.isFinite(first) && first !== 0 ? (s[i] / first) * base : null));
  });
  return { dates: keep.map((i) => dates[i]), series: out };
}

// One plain sentence under each metric tile. Returns "" when the number is missing.
export function plainReading(kind, b = {}, bench = "the market") {
  const n = (v) => Number.isFinite(v);
  switch (kind) {
    case "beta": {
      if (!n(b.beta)) return "";
      const diff = Math.round(Math.abs(b.beta - 1) * 100);
      const dir = b.beta >= 1 ? "more" : "less";
      return diff < 5 ? `Beta ${b.beta.toFixed(1)}: the fund moved about as much as ${bench}.` : `Beta ${b.beta.toFixed(1)}: the fund moved about ${diff}% ${dir} than ${bench}.`;
    }
    case "volatility": return n(b.volatility) ? `A typical year swings about ${(b.volatility * 100).toFixed(0)}% either way${n(b.benchVolatility) ? `, against ${(b.benchVolatility * 100).toFixed(0)}% for ${bench}` : ""}.` : "";
    case "sharpe": return n(b.sharpe) ? (b.sharpe >= 1 ? "Good: a solid return for the risk taken." : b.sharpe >= 0 ? "Modest: the return barely paid for the risk." : "Negative: earned less than cash would have.") : "";
    case "maxDrawdown": return n(b.maxDrawdown) ? `At its worst the fund fell ${(Math.abs(b.maxDrawdown) * 100).toFixed(0)}% from a peak before recovering or today.` : "";
    case "excess": return n(b.totalReturn) && n(b.benchReturn) ? `${b.totalReturn >= b.benchReturn ? "Ahead of" : "Behind"} ${bench} by ${(Math.abs(b.totalReturn - b.benchReturn) * 100).toFixed(1)} points.` : "";
    default: return "";
  }
}
