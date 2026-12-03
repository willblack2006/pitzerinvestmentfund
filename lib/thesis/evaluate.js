// Thesis evaluation: rule checks on every pillar KPI (free, daily), the health score and overall
// status per holding, and the per-symbol summary the board and timeline read.
const adb = require("../db");
const store = require("./store");
const health = require("./health");
const { evaluateKpi } = require("./kpi");
const metrics = require("./metrics");

const today = () => new Date().toISOString().slice(0, 10);

async function holdings() {
  try { return (await adb.many("SELECT symbol FROM positions WHERE shares > 0 ORDER BY marketValue DESC")).map((r) => r.symbol); } catch { return []; }
}

// Symbols with at least one live pillar, plus every holding (a holding with no pillars still
// gets a health row so the board can say "no pillars").
async function trackedSymbols() {
  await store.ready();
  const withPillars = (await adb.many("SELECT DISTINCT symbol FROM thesis_pillars WHERE retiredAt IS NULL")).map((r) => r.symbol);
  return [...new Set([...(await holdings()), ...withPillars])];
}

// The thesis as first pitched: the newest approved/executed pitch's thesis, else the first saved
// version of the Research thesis.
async function originalThesis(symbol) {
  const p = await metrics.latestPitch(symbol);
  if (p?.thesis?.trim()) return { text: p.thesis, from: `pitch #${p.id}`, at: p.decidedAt || p.createdAt };
  const v = await adb.one("SELECT text, createdAt FROM thesis_versions WHERE symbol = ? ORDER BY id ASC LIMIT 1", [symbol]);
  return v ? { text: v.text, from: "first saved version", at: v.createdAt } : null;
}

async function killTripped(symbol) {
  try { return (await adb.one("SELECT COUNT(*) AS n FROM tripwires WHERE symbol = ? AND status = 'tripped'", [symbol])).n; } catch { return 0; }
}

// Everything about one holding's thesis right now. `price` is optional (the board passes live
// prices; without one the bear adjustment is skipped).
async function summarize(symbol, { price = null, now = new Date().toISOString() } = {}) {
  await store.ready();
  const s = String(symbol).toUpperCase();
  const pillars = await store.listPillars(s);
  const note = (await adb.one("SELECT thesis, targetPrice, priceAtThesis, thesisStatus, updatedAt FROM research_notes WHERE symbol = ?", [s])) || null;
  const pitch = await metrics.latestPitch(s);
  const h = health.healthScore(pillars, { now, price, bearPrice: pitch?.bearPrice, basePrice: pitch?.basePrice, killTripped: await killTripped(s) });
  const orig = await originalThesis(s);
  const drift = orig && note?.thesis ? { ...health.drift(orig.text, note.thesis), from: orig.from } : null;
  const marks = await store.scenarioMarks(s);
  const lastMark = marks.at(-1) || null;
  const ev = lastMark && pitch ? health.expectedValue(lastMark, pitch, price) : null;
  const cats = await store.listCatalysts(s);
  return {
    symbol: s,
    status: health.overallStatus(pillars),
    health: h,
    pillars,
    thesis: note ? { hasText: !!note.thesis?.trim(), targetPrice: note.targetPrice, priceAtThesis: note.priceAtThesis, approvedStatus: note.thesisStatus, updatedAt: note.updatedAt } : null,
    pitch: pitch ? { id: pitch.id, status: pitch.status, bullPrice: pitch.bullPrice, basePrice: pitch.basePrice, bearPrice: pitch.bearPrice, createdAt: pitch.createdAt } : null,
    drift,
    scenario: lastMark ? { ...lastMark, expected: ev } : null,
    catalysts: { stats: health.catalystStats(cats), next: cats.filter((c) => c.state === "pending" || c.state === "late").slice(0, 3) },
    price,
  };
}

// Rule pass: every live pillar with a KPI gets at most one rule check per day. Then a health
// snapshot per tracked symbol. `read` is a metrics reader (tests pass a fake).
async function runRules({ symbols = null, read = metrics.reader(), now = new Date().toISOString(), prices = null, force = false } = {}) {
  await store.ready();
  const list = symbols || await trackedSymbols();
  const day = now.slice(0, 10);
  let checked = 0, moved = 0;
  const changes = [];
  for (const s of list) {
    for (const p of await store.listPillars(s)) {
      if (!p.kpi) continue;
      const already = await adb.one("SELECT id FROM thesis_checks WHERE pillarId = ? AND method = 'rule' AND substr(createdAt, 1, 10) = ? LIMIT 1", [p.id, day]);
      if (already && !force) continue;
      const def = metrics.definition(p.kpi.metric);
      const reading = await read(p.kpi.metric, s);
      const r = evaluateKpi(p.kpi, reading, { now, prev: p.lastValue, unit: def?.unit, label: def?.label });
      const detail = reading?.error ? `${r.detail} (${reading.error})` : r.detail;
      const evidence = [{ text: detail, source_url: reading?.sourceUrl || undefined, as_of: reading?.asOf || undefined }];
      const out = await store.recordCheck({ symbol: s, pillarId: p.id, status: r.status, method: "rule", score: health.SCORE[r.status] ?? null, evidence, detail, value: typeof r.value === "number" ? r.value : null });
      checked++;
      if (out.moved) { moved++; changes.push({ symbol: s, pillarId: p.id, from: out.prev, to: r.status, detail }); }
    }
  }
  const px = prices || {};
  for (const s of list) {
    const sum = await summarize(s, { price: px[s]?.price ?? px[s] ?? null, now });
    await store.writeHealth(s, { score: sum.health.score, status: sum.status, parts: { counts: sum.health.counts, adjustments: sum.health.adjustments, drift: sum.drift?.drifted || false } }, day);
  }
  return { symbols: list.length, checked, moved, changes };
}

// Board: every tracked symbol with its summary and health history.
async function board({ prices = {}, days = 180 } = {}) {
  const list = await trackedSymbols();
  const series = await store.healthSeries(list, { days });
  const owned = new Set(await holdings());
  const out = [];
  for (const s of list) out.push({ ...(await summarize(s, { price: prices[s]?.price ?? null })), owned: owned.has(s), history: series[s] || [] });
  return out;
}

module.exports = { runRules, summarize, board, trackedSymbols, originalThesis, holdings, today };
