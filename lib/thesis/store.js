// Thesis data: pillars, checks, versions, scenario marks, catalysts and health snapshots.
// Tables come from lib/schema/platform.js (WS1) plus lib/schema/thesis.js (this workstream).
const adb = require("../db");
const { sqlNow } = require("../db/time");
const { hasTable } = require("../db/introspect");
const { normalizeKpi } = require("./kpi");
const health = require("./health");

const STATUSES = ["intact", "watch", "weakened", "broken", "unknown"];
const ORIGINS = ["thesis", "catalyst", "kill", "variant", "member", "ai"];

// SQLite only: adds the thesis columns and tables on boot-time data (lib/schema/thesis.js). On Postgres
// the migrations own the schema, so this does nothing.
let migrated = false;
async function ready() {
  if (migrated || adb.driver === "postgres") return;
  require("../schema/thesis")(require("../../db"));
  migrated = true;
}
async function available() {
  for (const t of ["thesis_pillars", "thesis_checks", "thesis_versions", "scenario_marks"]) if (!(await hasTable(t))) return false;
  return true;
}

const err = (status, message) => Object.assign(new Error(message), { status, expose: true });
const clean = (s, n) => String(s ?? "").trim().slice(0, n);
const sym = (s) => String(s || "").toUpperCase().trim();
const parse = (s, fallback) => { try { return s ? JSON.parse(s) : fallback; } catch { return fallback; } };

// Feed items (WS1/WS7). Best effort: the feed may not exist yet, and a feed failure never
// blocks a thesis change.
async function feedPost(item) {
  try { return await require("../platform/feed").post(item); } catch { return null; }
}

// ---- Pillars ----

const pillarView = (p) => p && ({ ...p, kpi: parse(p.kpi, null) });
const memberId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

async function listPillars(symbol, { includeRetired = false } = {}) {
  await ready();
  return (await adb.many(`SELECT p.*, m.name AS createdByName FROM thesis_pillars p LEFT JOIN members m ON m.id = p.createdBy WHERE p.symbol = ? ${includeRetired ? "" : "AND p.retiredAt IS NULL"} ORDER BY p.ord, p.id`, [sym(symbol)])).map(pillarView);
}

async function getPillar(id) {
  await ready();
  return pillarView(await adb.one("SELECT p.*, m.name AS createdByName FROM thesis_pillars p LEFT JOIN members m ON m.id = p.createdBy WHERE p.id = ?", [Number(id)]));
}

async function createPillar({ symbol, pitchId = null, text, kpi = null, weight = 1, reviewDays = null, origin = "member", consensus = "", createdBy = null }) {
  await ready();
  const s = sym(symbol);
  if (!/^[A-Z0-9.\-^=]{1,12}$/.test(s)) throw err(400, "A pillar needs a ticker.");
  const t = clean(text, 600);
  if (t.length < 8) throw err(400, "Write the pillar as a sentence someone can check (8+ characters).");
  if ((await listPillars(s)).length >= 8) throw err(400, "A thesis can have at most 8 live pillars. Retire one first.");
  const k = normalizeKpi(kpi);
  const w = Number(weight) > 0 ? Math.min(5, Number(weight)) : 1;
  const ord = ((await adb.one("SELECT MAX(ord) AS m FROM thesis_pillars WHERE symbol = ?", [s]))?.m ?? 0) + 1;
  const now = sqlNow();
  const { id } = await adb.one(`INSERT INTO thesis_pillars (symbol, pitchId, ord, text, kpi, status, createdBy, createdAt, updatedAt, weight, reviewDays, origin, consensus)
    VALUES (?, ?, ?, ?, ?, 'unknown', ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    [s, pitchId ? Number(pitchId) : null, ord, t, k ? JSON.stringify(k) : null, memberId(createdBy), now, now, w, Number(reviewDays) > 0 ? Math.round(Number(reviewDays)) : null, ORIGINS.includes(origin) ? origin : "member", clean(consensus, 400)]);
  return getPillar(id);
}

async function updatePillar(id, fields) {
  await ready();
  const p = await getPillar(id);
  if (!p) throw err(404, "No such pillar.");
  const sets = [], vals = [];
  if ("text" in fields) { const t = clean(fields.text, 600); if (t.length < 8) throw err(400, "Write the pillar as a sentence someone can check."); sets.push("text = ?"); vals.push(t); }
  if ("kpi" in fields) { const k = normalizeKpi(fields.kpi); sets.push("kpi = ?"); vals.push(k ? JSON.stringify(k) : null); }
  if ("weight" in fields) { sets.push("weight = ?"); vals.push(Number(fields.weight) > 0 ? Math.min(5, Number(fields.weight)) : 1); }
  if ("reviewDays" in fields) { sets.push("reviewDays = ?"); vals.push(Number(fields.reviewDays) > 0 ? Math.round(Number(fields.reviewDays)) : null); }
  if ("consensus" in fields) { sets.push("consensus = ?"); vals.push(clean(fields.consensus, 400)); }
  if ("ord" in fields && Number.isInteger(Number(fields.ord))) { sets.push("ord = ?"); vals.push(Number(fields.ord)); }
  if (!sets.length) return p;
  await adb.run(`UPDATE thesis_pillars SET ${sets.join(", ")}, updatedAt = ? WHERE id = ?`, [...vals, sqlNow(), p.id]);
  return getPillar(p.id);
}

async function retirePillar(id, { by = "" } = {}) {
  await ready();
  const p = await getPillar(id);
  if (!p) throw err(404, "No such pillar.");
  const now = sqlNow();
  await adb.run("UPDATE thesis_pillars SET retiredAt = ?, updatedAt = ? WHERE id = ?", [now, now, p.id]);
  await feedPost({ kind: "thesis_change", actorType: "member", symbol: p.symbol, title: `${p.symbol}: pillar retired`, body: JSON.stringify({ pillarId: p.id, text: p.text, by }), importance: "low" });
  return getPillar(p.id);
}

// ---- Checks and status ----

// Records one check on a pillar (or the whole thesis when pillarId is null) and moves the
// pillar's status when the method is allowed to:
//   member: always (a member's call stands until a member changes it);
//   ai:     only through an approved proposal (callers pass approved: true);
//   rule:   only while the status was last set by a rule, or never set.
// Returns { checkId, moved, prev, status, overridden }.
async function recordCheck({ symbol, pillarId = null, status, method, runId = null, score = null, evidence = [], detail = "", value = null, memberId = null, by = null, approved = false }) {
  await ready();
  if (!STATUSES.includes(status)) throw err(400, `Status must be one of ${STATUSES.join(", ")}.`);
  if (!["rule", "ai", "member"].includes(method)) throw err(400, "Unknown check method.");
  const p = pillarId ? await getPillar(pillarId) : null;
  if (pillarId && !p) throw err(404, "No such pillar.");
  const s = p ? p.symbol : sym(symbol);
  const ev = (Array.isArray(evidence) ? evidence : [evidence]).filter(Boolean).slice(0, 6).map((e) => (typeof e === "string" ? { text: clean(e, 500) } : { text: clean(e.text, 500), source_url: e.source_url ? clean(e.source_url, 500) : undefined, as_of: e.as_of ? clean(e.as_of, 30) : undefined }));
  const prev = p ? p.status : null;
  const now = sqlNow();
  const { id: checkId } = await adb.one("INSERT INTO thesis_checks (symbol, pillarId, runId, status, score, evidence, method, createdAt, value, detail, memberId, prevStatus) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    [s, p ? p.id : null, runId, status, Number.isFinite(score) ? score : null, JSON.stringify(ev), method, now, Number.isFinite(value) ? value : null, clean(detail, 500), memberId, prev]);
  let moved = false, overridden = false;
  if (p) {
    const ruleMayMove = !p.statusBy || p.statusBy === "rule";
    const may = method === "member" || (method === "ai" && approved) || (method === "rule" && ruleMayMove);
    const sets = ["lastCheckAt = ?"]; const vals = [now];
    if (Number.isFinite(value)) { sets.push("lastValue = ?"); vals.push(value); }
    if (may && status !== p.status) {
      sets.push("status = ?", "statusBy = ?", "statusAt = ?");
      vals.push(status, method === "member" ? clean(by, 80) || "member" : method, now);
      moved = true;
    } else if (may && method === "member") {
      sets.push("statusBy = ?", "statusAt = ?"); vals.push(clean(by, 80) || "member", now);
    } else if (!may && method === "rule" && status !== p.status) overridden = true;
    await adb.run(`UPDATE thesis_pillars SET ${sets.join(", ")}, updatedAt = ? WHERE id = ?`, [...vals, now, p.id]);
    if (moved) await adb.run("UPDATE thesis_checks SET moved = 1 WHERE id = ?", [checkId]);
    // Agents can trigger on this (spec trigger "thesis_change").
    if (moved) { try { await require("../platform/bus").emit("thesis_change", { symbol: s, pillarId: p.id, from: prev, status, method }); } catch { /* bus optional */ } }
    if (moved) {
      await feedPost({
        kind: "thesis_change", actorType: method === "member" ? "member" : method === "ai" ? "agent" : "system", actorId: memberId || null, runId, symbol: s,
        title: `${s} pillar ${prev} → ${status}`, body: JSON.stringify({ pillarId: p.id, pillar: p.text, from: prev, to: status, method, detail: clean(detail, 300) }),
        importance: status === "broken" || status === "weakened" ? "high" : "normal",
      });
    }
  }
  return { checkId, moved, prev, status, overridden };
}

async function checks(symbol, { pillarId = null, since = null, limit = 300 } = {}) {
  await ready();
  const where = ["symbol = ?"], vals = [sym(symbol)];
  if (pillarId) { where.push("pillarId = ?"); vals.push(Number(pillarId)); }
  if (since) { where.push("createdAt >= ?"); vals.push(since); }
  return (await adb.many(`SELECT c.*, m.name AS memberName FROM thesis_checks c LEFT JOIN members m ON m.id = c.memberId WHERE ${where.map((w) => `c.${w}`).join(" AND ")} ORDER BY c.createdAt DESC, c.id DESC LIMIT ?`, [...vals, limit]))
    .map((c) => ({ ...c, evidence: parse(c.evidence, []) }));
}

// ---- Versions (written on every thesis save) ----

async function saveVersion({ symbol, text, targetPrice = null, editedBy = null, note = "" }) {
  await ready();
  const s = sym(symbol);
  const last = await adb.one("SELECT text, targetPrice FROM thesis_versions WHERE symbol = ? ORDER BY id DESC LIMIT 1", [s]);
  const tp = Number(targetPrice) > 0 ? Number(targetPrice) : null;
  if (last && last.text === String(text || "") && (last.targetPrice ?? null) === tp) return null; // nothing changed
  const row = await adb.one("INSERT INTO thesis_versions (symbol, text, targetPrice, editedBy, createdAt, note) VALUES (?, ?, ?, ?, ?, ?) RETURNING id", [s, String(text || "").slice(0, 20000), tp, memberId(editedBy), sqlNow(), clean(note, 200)]);
  return row.id;
}

async function versions(symbol, { limit = 50 } = {}) {
  await ready();
  return adb.many("SELECT v.*, m.name AS editedByName FROM thesis_versions v LEFT JOIN members m ON m.id = v.editedBy WHERE v.symbol = ? ORDER BY v.id DESC LIMIT ?", [sym(symbol), limit]);
}

// ---- Scenario probabilities ----

async function addScenarioMark({ symbol, runId = null, bullProb, baseProb, bearProb, note = "", memberId = null, source = "member" }) {
  await ready();
  const p = health.normalizeProbs({ bullProb, baseProb, bearProb });
  if (!p) throw err(400, "Give bull, base and bear probabilities (they're scaled to add up to 100%).");
  const row = await adb.one("INSERT INTO scenario_marks (symbol, runId, bullProb, baseProb, bearProb, note, createdAt, memberId, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    [sym(symbol), runId, round3(p.bullProb), round3(p.baseProb), round3(p.bearProb), clean(note, 400), sqlNow(), memberId == null ? null : Number(memberId), source === "agent" ? "agent" : "member"]);
  return row.id;
}
const round3 = (x) => Math.round(x * 1000) / 1000;

async function scenarioMarks(symbol, { limit = 100 } = {}) {
  await ready();
  return adb.many("SELECT s.*, m.name AS memberName FROM scenario_marks s LEFT JOIN members m ON m.id = s.memberId WHERE s.symbol = ? ORDER BY s.createdAt ASC, s.id ASC LIMIT ?", [sym(symbol), limit]);
}

// ---- Catalysts ----

async function listCatalysts(symbol) {
  await ready();
  const today = new Date().toISOString().slice(0, 10);
  return (await adb.many("SELECT * FROM thesis_catalysts WHERE symbol = ? ORDER BY COALESCE(dueDate, '9999') ASC, id ASC", [sym(symbol)])).map((c) => ({ ...c, state: health.catalystState(c, today) }));
}

async function addCatalyst({ symbol, text, dueDate = null, pitchId = null, pillarId = null, createdBy = "" }) {
  await ready();
  const t = clean(text, 300);
  if (t.length < 4) throw err(400, "Describe the catalyst.");
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw err(400, "Due date must be YYYY-MM-DD.");
  const { id } = await adb.one("INSERT INTO thesis_catalysts (symbol, text, dueDate, pitchId, pillarId, createdBy) VALUES (?, ?, ?, ?, ?, ?) RETURNING id", [sym(symbol), t, dueDate || null, pitchId, pillarId, clean(createdBy, 80)]);
  return adb.one("SELECT * FROM thesis_catalysts WHERE id = ?", [id]);
}

async function resolveCatalyst(id, { status, note = "", by = "" }) {
  await ready();
  const c = await adb.one("SELECT * FROM thesis_catalysts WHERE id = ?", [Number(id)]);
  if (!c) throw err(404, "No such catalyst.");
  if (!["pending", "hit", "miss", "dropped"].includes(status)) throw err(400, "Status must be pending, hit, miss or dropped.");
  await adb.run("UPDATE thesis_catalysts SET status = ?, note = ?, resolvedAt = ?, resolvedBy = ? WHERE id = ?", [status, clean(note, 300), status === "pending" ? null : sqlNow(), clean(by, 80), c.id]);
  if (status === "hit" || status === "miss") {
    await feedPost({ kind: "thesis_change", actorType: "member", symbol: c.symbol, title: `${c.symbol} catalyst ${status === "hit" ? "happened" : "missed"}: ${c.text.slice(0, 80)}`, body: JSON.stringify({ catalystId: c.id, status, by }), importance: "normal" });
  }
  return adb.one("SELECT * FROM thesis_catalysts WHERE id = ?", [c.id]);
}

async function deleteCatalyst(id) {
  await ready();
  return (await adb.run("DELETE FROM thesis_catalysts WHERE id = ?", [Number(id)])).changes;
}

// ---- Health snapshots ----

async function writeHealth(symbol, { score, status, parts }, date = new Date().toISOString().slice(0, 10)) {
  await ready();
  await adb.run("INSERT INTO thesis_health (symbol, date, score, status, parts) VALUES (?, ?, ?, ?, ?) ON CONFLICT(symbol, date) DO UPDATE SET score = excluded.score, status = excluded.status, parts = excluded.parts",
    [sym(symbol), date, score, status, JSON.stringify(parts || {})]);
}

async function healthSeries(symbols, { days = 180 } = {}) {
  await ready();
  if (!symbols.length) return {};
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  const rows = await adb.many(`SELECT symbol, date, score, status FROM thesis_health WHERE date >= ? AND symbol IN (${symbols.map(() => "?").join(",")}) ORDER BY date`, [since, ...symbols.map(sym)]);
  const out = {};
  for (const r of rows) (out[r.symbol] ||= []).push({ date: r.date, score: r.score, status: r.status });
  return out;
}

module.exports = {
  STATUSES, ORIGINS, ready, available, feedPost,
  listPillars, getPillar, createPillar, updatePillar, retirePillar,
  recordCheck, checks, saveVersion, versions, addScenarioMark, scenarioMarks,
  listCatalysts, addCatalyst, resolveCatalyst, deleteCatalyst, writeHealth, healthSeries,
};
