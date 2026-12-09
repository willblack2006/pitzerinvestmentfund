// FD-18 thesis KPI drift: for every live thesis pillar that has a KPI rule, the latest value against what the
// thesis expected, how close it sits to the line, which way it moved since the previous check, and a flag.
// Reads what the nightly rule pass (lib/thesis/evaluate.runRules) already stored; it does not fetch anything.
const adb = require("./db");
const store = require("./thesis/store");
const evaluate = require("./thesis/evaluate");
const { evaluateKpi, describeRule } = require("./thesis/kpi");
const metrics = require("./thesis/metrics");

const DAY = 864e5;
const STALE_DAYS = 10; // a rule check older than this (when the KPI sets no limit) is called stale

// Distance from the line as a fraction of the line, positive = on the right side. null when it has no single line.
function headroom(kpi, v) {
  const line = kpi.value;
  if (typeof v !== "number") return null;
  const rel = (d, l) => d / Math.max(Math.abs(l), 1e-9);
  switch (kpi.op) {
    case ">": case ">=": case "crosses_above": return rel(v - line, line);
    case "<": case "<=": case "crosses_below": return rel(line - v, line);
    case "between": return Math.min(rel(v - line[0], line[0]), rel(line[1] - v, line[1]));
    default: return null;
  }
}

// Pure: one pillar + its two latest rule checks -> a drift row.
function driftRow({ pillar, symbol, last = null, prev = null, now = Date.now() }) {
  const kpi = pillar.kpi, def = metrics.definition(kpi.metric);
  const unit = def?.unit || null, label = def?.label || kpi.label || kpi.metric;
  const value = typeof pillar.lastValue === "number" ? pillar.lastValue : typeof last?.value === "number" ? last.value : null;
  const checkedAt = last?.createdAt || pillar.lastCheckAt || null;
  const ev = (() => { try { return JSON.parse(last?.evidence || "[]")[0] || {}; } catch { return {}; } })();
  const out = { symbol, pillarId: pillar.id, pillar: pillar.text, metric: kpi.metric, label, unit, expected: describeRule(kpi, unit), rule: { op: kpi.op, value: kpi.value }, value, previous: typeof prev?.value === "number" ? prev.value : null, checkedAt, asOf: ev.as_of || null, sourceUrl: ev.source_url || null, status: pillar.status };
  const ageDays = checkedAt ? (now - Date.parse(String(checkedAt).replace(" ", "T") + (/Z|[+-]\d\d:?\d\d$/.test(checkedAt) ? "" : "Z"))) / DAY : null;
  const limit = Number(kpi.staleAfterDays) || STALE_DAYS;
  if (value == null) return { ...out, flag: "no_reading", headroom: null, trend: null, detail: `No reading for ${label} has been stored${checkedAt ? "" : " (the rule pass has not run for this pillar)"}.` };
  const r = evaluateKpi(kpi, { value, asOf: out.asOf }, { now: new Date(now).toISOString(), prev: out.previous, unit, label });
  const hr = headroom(kpi, value);
  const prevHr = out.previous != null ? headroom(kpi, out.previous) : null;
  const trend = hr != null && prevHr != null ? (hr < prevHr - 0.005 ? "toward_line" : hr > prevHr + 0.005 ? "away_from_line" : "flat") : null;
  let flag = r.passed === false ? "breached" : r.passed && hr != null && hr < 0.1 ? "near" : r.passed && trend === "toward_line" && hr != null && hr < 0.25 ? "drifting" : "on_track";
  if (ageDays != null && ageDays > limit && flag !== "breached") flag = "stale";
  return { ...out, flag, headroom: hr, trend, ageDays: ageDays == null ? null : Math.round(ageDays), detail: r.detail };
}

const ORDER = { breached: 0, near: 1, drifting: 2, stale: 3, no_reading: 4, on_track: 5 };

async function build({ symbols = null, now = Date.now() } = {}) {
  if (!(await store.available())) return { rows: [], counts: {}, asOf: new Date(now).toISOString(), note: "Thesis tracking has no data yet." };
  const list = symbols || await evaluate.trackedSymbols();
  const rows = [];
  for (const s of list) {
    for (const p of await store.listPillars(s)) {
      if (!p.kpi) continue;
      const checks = await adb.many("SELECT value, evidence, createdAt FROM thesis_checks WHERE pillarId = ? AND method = 'rule' ORDER BY id DESC LIMIT 2", [p.id]);
      rows.push(driftRow({ pillar: p, symbol: s, last: checks[0] || null, prev: checks[1] || null, now }));
    }
  }
  rows.sort((a, b) => ORDER[a.flag] - ORDER[b.flag] || a.symbol.localeCompare(b.symbol));
  const counts = {};
  for (const r of rows) counts[r.flag] = (counts[r.flag] || 0) + 1;
  const asOf = rows.map((r) => r.checkedAt).filter(Boolean).sort().at(-1) || null;
  return { rows, counts, asOf, source: "Thesis KPI rule checks (nightly)", note: rows.length ? null : "No thesis pillar has a KPI rule yet. Add one on a thesis pillar to track it here." };
}

module.exports = { build, driftRow, headroom };
