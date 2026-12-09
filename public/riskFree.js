// How every Sharpe ratio is shown (D3, B-04). The API returns { value, rf, rfSource }: rf is the
// average annual 3-month T-bill rate the ratio used, rfSource "fred" | "cache" | "fallback".
const pct1 = (v) => `${(v * 100).toFixed(1)}%`;

export function sharpeValue(sh, digits = 2) {
  const v = sh && typeof sh === "object" ? sh.value : sh;
  return Number.isFinite(v) ? v.toFixed(digits) : "—";
}

// "vs 3-mo T-bill 4.3%" (plus "(assumed)" when FRED was unreachable and no copy was cached).
export function rfLabel(sh) {
  if (!sh || typeof sh !== "object" || !Number.isFinite(sh.rf)) return "";
  return `vs 3-mo T-bill ${pct1(sh.rf)}${sh.rfSource === "fallback" ? " (assumed; live rate unavailable)" : ""}`;
}

// "Sharpe 1.12 · vs 3-mo T-bill 4.3%"
export function sharpeText(sh) {
  const rf = rfLabel(sh);
  return `Sharpe ${sharpeValue(sh)}${rf ? ` · ${rf}` : ""}`;
}
