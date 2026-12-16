// Screener provider: Finviz when a key is set, otherwise the last stored snapshot. Rows carry source/as_of/license.
const adb = require("../db");
const finviz = require("./finviz");
const { FIELDS, SIZES, field, withDerived, withSectorRanks, withScores, isStock } = require("./fields");

const MAX_AGE_MS = 60 * 1000;   // on-demand pulls reuse a result newer than this
let lastPull = { at: 0, key: "", rows: null };

async function saveSnapshot(rows) {
  universeCache = { at: 0, rows: null };
  await adb.tx(async (t) => {
    for (const r of rows) {
      await t.run(
        "INSERT INTO screen_snapshot (symbol, payload, source, as_of, license) VALUES (@symbol, @payload, @source, @as_of, @license) ON CONFLICT (symbol) DO UPDATE SET payload = excluded.payload, source = excluded.source, as_of = excluded.as_of, license = excluded.license",
        { symbol: r.symbol, payload: JSON.stringify(r), source: r.source, as_of: r.as_of, license: r.license });
    }
  });
}

async function snapshotRows() {
  return (await adb.many("SELECT payload FROM screen_snapshot ORDER BY symbol")).map((r) => {
    const row = JSON.parse(r.payload);
    return row;
  });
}

const CAP_MIN = { mega: 200e9, large: 10e9, mid: 2e9, small: 300e6, micro: 0 };
function matches(r, f) {
  if (f.sector && String(r.sector || "").toLowerCase() !== String(f.sector).toLowerCase()) return false;
  if (f.marketCap && CAP_MIN[f.marketCap] != null && !((r.marketCap ?? 0) >= CAP_MIN[f.marketCap])) return false;
  if (f.peMax != null && !(r.pe != null && r.pe > 0 && r.pe <= Number(f.peMax))) return false;
  if (f.dividendYieldMin != null && !((r.dividendYield ?? 0) >= Number(f.dividendYieldMin))) return false;
  if (f.priceMin != null && !((r.price ?? 0) >= Number(f.priceMin))) return false;
  if (f.avgVolumeMin != null && !((r.avgVolume ?? r.volume ?? 0) >= Number(f.avgVolumeMin))) return false;
  return true;
}

// Returns { rows, source, as_of, configured, stale }.
async function screen(filters = {}, { limit = 100, refresh = false, fetchImpl } = {}) {
  const key = JSON.stringify(filters);
  if (finviz.configured()) {
    if (!refresh && lastPull.key === key && Date.now() - lastPull.at < MAX_AGE_MS) return { rows: lastPull.rows.slice(0, limit), source: "finviz", as_of: lastPull.rows[0]?.as_of || null, configured: true, stale: false };
    try {
      // An unfiltered pull is the whole universe and is stored whole; a filtered one only needs what was asked for.
      const rows = await finviz.screen({ filters, limit: Object.keys(filters).length ? Math.max(limit, 100) : 100000 }, { fetchImpl });
      lastPull = { at: Date.now(), key, rows };
      if (!Object.keys(filters).length) await saveSnapshot(rows);   // only an unfiltered pull is the "universe"
      return { rows: rows.slice(0, limit), source: "finviz", as_of: rows[0]?.as_of || null, configured: true, stale: false };
    } catch (e) {
      const rows = (await snapshotRows()).filter((r) => matches(r, filters));
      return { rows: rows.slice(0, limit), source: "snapshot", as_of: rows[0]?.as_of || null, configured: true, stale: true, error: e.message };
    }
  }
  const rows = (await snapshotRows()).filter((r) => matches(r, filters));
  return { rows: rows.slice(0, limit), source: rows.length ? "snapshot" : "none", as_of: rows[0]?.as_of || null, configured: false, stale: rows.length > 0 };
}

// ---- Local screening over the stored universe (the nightly full pull) ----
// Filters are { field, op, value } over the field registry (lib/data/fields.js), with exact thresholds:
//   number fields: min (>=), max (<=), between [low, high] (either end may be null)
//   enum fields:   in [values], notIn [values] (case-insensitive)
// A number filter fails on a blank value, so "P/E under 15" leaves out stocks with no P/E.

const UNIVERSE_TTL_MS = 5 * 60 * 1000;
let universeCache = { at: 0, rows: null };
async function universeRows() {
  if (universeCache.rows && Date.now() - universeCache.at < UNIVERSE_TTL_MS) return universeCache.rows;
  const rows = withScores(withSectorRanks((await snapshotRows()).map(withDerived)));
  universeCache = { at: Date.now(), rows };
  return rows;
}

const OPS = { number: ["min", "max", "between"], enum: ["in", "notIn"] };
const finite = (v) => v !== null && v !== "" && v !== undefined && Number.isFinite(Number(v));

// One filter in, a clean one or an error out. Never throws.
function cleanFilter(f) {
  const def = f && field(f.field);
  if (!def || !OPS[def.type]) return { error: `Unknown field "${String(f?.field ?? "").slice(0, 40)}".` };
  if (!OPS[def.type].includes(f.op)) return { error: `${def.label} can't use "${String(f.op).slice(0, 20)}".` };
  if (def.type === "enum") {
    const vals = [].concat(f.value ?? []).map((v) => String(v).trim().slice(0, 80)).filter(Boolean).slice(0, 60);
    return vals.length ? { filter: { field: def.key, op: f.op, value: vals } } : { error: `Pick at least one ${def.label.toLowerCase()}.` };
  }
  if (f.op === "between") {
    let [lo, hi] = [].concat(f.value ?? []).map((v) => (finite(v) ? Number(v) : null));
    if (lo == null && hi == null) return { error: `${def.label} needs a number.` };
    if (lo != null && hi != null && lo > hi) [lo, hi] = [hi, lo];
    return { filter: { field: def.key, op: "between", value: [lo ?? null, hi ?? null] } };
  }
  if (!finite(f.value)) return { error: `${def.label} needs a number.` };
  return { filter: { field: def.key, op: f.op, value: Number(f.value) } };
}

function parseFilters(list = []) {
  const filters = [], errors = [];
  for (const f of [].concat(list).slice(0, 30)) {
    const out = cleanFilter(f);
    if (out.filter) filters.push(out.filter); else errors.push(out.error);
  }
  return { filters, errors };
}

// URL form, one per `f` parameter: "pe:max:20", "marketCap:between:300000000,2000000000", "sector:in:Technology|Healthcare".
function fromParam(s) {
  const str = String(s || "");
  const a = str.indexOf(":"), b = str.indexOf(":", a + 1);
  if (a < 0 || b < 0) return { field: str, op: "" };
  const fieldKey = str.slice(0, a), op = str.slice(a + 1, b), raw = str.slice(b + 1);
  if (op === "in" || op === "notIn") return { field: fieldKey, op, value: raw.split("|") };
  if (op === "between") return { field: fieldKey, op, value: raw.split(",").map((v) => (v === "" ? null : v)) };
  return { field: fieldKey, op, value: raw };
}
function toParam(f) {
  const v = f.op === "in" || f.op === "notIn" ? f.value.join("|") : f.op === "between" ? f.value.map((x) => (x == null ? "" : x)).join(",") : f.value;
  return `${f.field}:${f.op}:${v}`;
}

// The screener's original query keys (and saved views made with them) as registry filters.
function fromLegacy(q = {}) {
  const out = [];
  if (q.marketCap && SIZES[q.marketCap]) out.push({ field: "marketCap", op: "between", value: SIZES[q.marketCap] });
  if (q.sector) out.push({ field: "sector", op: "in", value: [q.sector] });
  if (finite(q.peMax)) out.push({ field: "pe", op: "max", value: q.peMax });
  if (finite(q.dividendYieldMin)) out.push({ field: "dividendYield", op: "min", value: q.dividendYieldMin });
  if (finite(q.avgVolumeMin)) out.push({ field: "avgVolume", op: "min", value: q.avgVolumeMin });
  if (finite(q.priceMin)) out.push({ field: "price", op: "min", value: q.priceMin });
  return out;
}

// A multi-value field (index membership, "DJIA, NDX, S&P 500") matches when any of its parts does.
const partsOf = (def, v) => (v == null ? [] : def?.multi ? String(v).split(",").map((x) => x.trim()).filter(Boolean) : [String(v)]);
function passes(r, f) {
  const v = r[f.field];
  if (f.op === "in" || f.op === "notIn") {
    const parts = partsOf(field(f.field), v).map((x) => x.toLowerCase());
    const hit = f.value.some((x) => parts.includes(x.toLowerCase()));
    return f.op === "in" ? hit : !hit;
  }
  if (v == null || !Number.isFinite(v)) return false;
  if (f.op === "min") return v >= f.value;
  if (f.op === "max") return v <= f.value;
  const [lo, hi] = f.value;
  return (lo == null || v >= lo) && (hi == null || v <= hi);
}

// sort: "-marketCap" (descending) or "pe" (ascending). Blanks always sort last.
function sorter(sort) {
  const desc = String(sort || "").startsWith("-");
  const def = field(String(sort || "").replace(/^-/, "")) || field("marketCap");
  const key = def.key, dir = desc || !sort ? -1 : 1;
  return (a, b) => {
    const x = a[key], y = b[key];
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * dir;
  };
}

// Returns { rows, matched, total, offset, limit, funnel: [{ field, count }], source, as_of, stale }.
// universe: "stocks" (default: operating companies only) or "all" (adds ETFs, closed-end funds, trusts and units).
async function runScreen({ filters = [], sort = "-marketCap", limit = 100, offset = 0, keep = null, universe = "stocks" } = {}) {
  const every = await universeRows();
  const all = every.filter((r) => (!keep || keep(r)) && (universe === "all" || isStock(r)));
  const funds = universe === "all" ? 0 : every.filter((r) => (!keep || keep(r)) && !isStock(r)).length;   // licensing first: total, matched, offset and rows all count the same rows
  let cur = all;
  const funnel = [];
  for (const f of filters) { cur = cur.filter((r) => passes(r, f)); funnel.push({ field: f.field, count: cur.length }); }
  const sorted = [...cur].sort(sorter(sort));
  const start = Math.max(0, Number(offset) || 0);
  const rows = sorted.slice(start, start + limit);
  const asOf = all.reduce((m, r) => (r.as_of && r.as_of > m ? r.as_of : m), "") || null;
  const stale = !!asOf && Date.now() - Date.parse(asOf) > 4 * 864e5;   // the pull runs every weekday; 4 days covers a long weekend
  return { rows, matched: cur.length, total: all.length, hiddenFunds: funds, universe, offset: start, limit, funnel, source: all.length ? "snapshot" : "none", as_of: asOf, stale };
}

// What the screener page needs to build its filter picker: each field with whether the stored pull has it,
// and the values the enum fields take (with counts).
async function fieldInfo() {
  const every = await universeRows();
  const all = every.filter(isStock);   // coverage and typical values describe stocks, the default universe
  const values = {};
  for (const f of FIELDS.filter((x) => x.type === "enum")) {
    const counts = new Map();
    for (const r of (f.key === "assetType" ? every : all)) for (const v of partsOf(f, r[f.key])) counts.set(v, (counts.get(v) || 0) + 1);
    values[f.key] = [...counts].sort((a, b) => a[0].localeCompare(b[0])).map(([value, count]) => ({ value, count }));
  }
  // Per field: how many stocks have a value (coverage, 0 to 1) and, for numbers, the 10th/25th/50th/75th/90th
  // percentiles, so the picker can say what a normal value looks like.
  const stats = (f) => {
    const vals = all.map((r) => r[f.key]).filter((v) => v != null && v !== "" && (f.type !== "number" || Number.isFinite(v)));
    const out = { coverage: all.length ? Math.round((vals.length / all.length) * 1000) / 1000 : 0 };
    if (f.type === "number" && vals.length >= 20) {
      vals.sort((a, b) => a - b);
      const q = (p) => vals[Math.min(vals.length - 1, Math.floor(p * (vals.length - 1)))];
      out.typical = { p10: q(0.1), p25: q(0.25), p50: q(0.5), p75: q(0.75), p90: q(0.9) };
    }
    return out;
  };
  return {
    fields: FIELDS.map(({ derive, ...f }) => ({ ...f, ...stats(f), available: all.length ? all.some((r) => r[f.key] != null) || (f.key === "assetType" && every.length > 0) : false })),
    values, sizes: SIZES, stocks: all.length, funds: every.length - all.length,
  };
}

module.exports = { passes, screen, saveSnapshot, snapshotRows, matches, universeRows, runScreen, parseFilters, cleanFilter, fromParam, toParam, fromLegacy, fieldInfo, _reset: () => { lastPull = { at: 0, key: "", rows: null }; universeCache = { at: 0, rows: null }; } };
