// Pure helpers for the table kit and for view state in the URL. No DOM, so node tests can import this file.

// One CSV field: quote when it holds a comma, quote, CR or LF; double inner quotes; null/undefined are empty.
export function csvField(v) {
  if (v == null) return "";
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
// TSV for pasting into Sheets: tabs and newlines inside a cell become spaces, so the grid stays intact.
export function tsvField(v) {
  return v == null ? "" : String(v).replace(/[\t\r\n]+/g, " ");
}
// rows: array of arrays (first row is usually the header).
export function toCsv(rows) { return rows.map((r) => r.map(csvField).join(",")).join("\r\n") + "\r\n"; }
export function toTsv(rows) { return rows.map((r) => r.map(tsvField).join("\t")).join("\n") + "\n"; }

// Columns: [{ key, label, value?(row) }]. Plain values only, no HTML. Returns array of arrays with header first.
export function tableMatrix(columns, rows) {
  return [columns.map((c) => c.label), ...rows.map((r) => columns.map((c) => (c.value ? c.value(r) : r[c.key])))];
}

// ---- View state in the hash query: "#/holdings?period=ytd" ----
export function hashParts(hash) {
  const h = String(hash || "").replace(/^#/, "");
  const i = h.indexOf("?");
  return { path: i < 0 ? h : h.slice(0, i), params: new URLSearchParams(i < 0 ? "" : h.slice(i + 1)) };
}
// Read keys: the URL wins, then the saved pref, then the default. `prefs` maps key -> saved value.
export function readViewState(hash, defaults, prefs = {}) {
  const { params } = hashParts(hash);
  const out = {};
  for (const [k, d] of Object.entries(defaults)) out[k] = params.get(k) ?? prefs[k] ?? d;
  return out;
}
// New hash with `state` written to the query. Values equal to their default (or empty) are left out; other keys stay.
export function writeViewState(hash, state, defaults = {}) {
  const { path, params } = hashParts(hash);
  for (const [k, v] of Object.entries(state)) {
    if (v == null || v === "" || v === defaults[k]) params.delete(k); else params.set(k, String(v));
  }
  const q = params.toString();
  return `#${path}${q ? `?${q}` : ""}`;
}
