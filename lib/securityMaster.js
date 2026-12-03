// Security master (public-data rebuild plan, step 1.3): one list of listed securities and one
// shared way to turn a name from any source ("APPLE INC COM", "Alphabet Inc. - Class A",
// "Lockheed Martin Corporation") into a ticker. Every later dataset (congress trades, contracts,
// lobbying, patents, 13F) goes through match() instead of reinventing fuzzy matching.
//
// securities          (wh.securities on SQLite, facts.securities on Postgres) rebuildable, refreshed from SEC + Nasdaq Trader by the "security-master" collector
// security_aliases    in pif.db, because members review it: name as seen -> CIK/ticker, with how it
//                     was matched and who confirmed it. A confirmed or rejected alias is reused forever.
//
// match() order: a reviewed alias, then an exact normalized-name or ticker match, then trigram
// similarity. A best guess at or above AUTO is accepted; below it the alias goes to the review
// queue (#/name-matches) with the top candidates, and match() returns no ticker until a member
// confirms one.
const adb = require("./db");
const { sqlNow } = require("./db/time");
const warehouse = require("./warehouse");

const AUTO = 0.9;    // similarity at or above this is accepted without review
const SUGGEST = 0.5; // candidates below this aren't worth showing

const ALIASES_DDL = `
  CREATE TABLE IF NOT EXISTS security_aliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    alias_norm TEXT NOT NULL,
    alias_raw TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT '',
    cik TEXT,
    ticker TEXT,
    confidence REAL,
    method TEXT NOT NULL DEFAULT 'pending',   -- exact | ticker | fuzzy | member | pending
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('auto','pending','confirmed','rejected')),
    candidates TEXT,                          -- JSON [{cik, ticker, name, score}] shown in the review queue
    seen INTEGER NOT NULL DEFAULT 1,
    reviewed_by INTEGER REFERENCES members(id) ON DELETE SET NULL,
    reviewed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (alias_norm)
  );
  CREATE INDEX IF NOT EXISTS security_aliases_status ON security_aliases(status, seen);
`;
const SECURITIES_DDL = `
  CREATE TABLE IF NOT EXISTS wh.securities (
    ticker TEXT PRIMARY KEY,
    cik TEXT,
    name TEXT NOT NULL,
    name_norm TEXT NOT NULL,
    exchange TEXT,
    is_etf INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS wh.securities_by_norm ON securities(name_norm);
  CREATE INDEX IF NOT EXISTS wh.securities_by_cik ON securities(cik);
`;

// Creates the tables on SQLite (once). A no-op on Postgres: the migrations own that schema.
let tablesReady = null;
function ensureTables() {
  if (adb.driver === "postgres") return Promise.resolve();
  if (!tablesReady) {
    tablesReady = (async () => {
      await adb.exec(ALIASES_DDL);
      await warehouse.attach();
      await adb.exec(SECURITIES_DDL);
    })().catch((err) => { tablesReady = null; throw err; });
  }
  return tablesReady;
}

// ---- Normalizing ----
const LEGAL = /\b(INC|INCORPORATED|CORP|CORPORATION|CO|COMPANY|LTD|LIMITED|PLC|LLC|LP|L P|NV|N V|SA|S A|AG|SE|HOLDINGS?|GROUP|THE|COM|COMMON|STOCK|SHARES?|ORD|ORDINARY|ADR|ADS|SPONSORED|NEW|DEL|DE)\b/g;
const CLASS = /\b(CLASS|CL|SERIES|SER)\s+[A-Z]\b/g;
function normalize(name) {
  return String(name || "")
    .toUpperCase()
    .replace(/&/g, " AND ")
    .replace(/\([^)]*\)/g, " ")       // "(The)", "(NEW)", "(DE)"
    .replace(/[^A-Z0-9 ]+/g, " ")     // punctuation, dashes, slashes
    .replace(CLASS, " ")
    .replace(LEGAL, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function trigrams(s) {
  const t = `  ${s} `;
  const out = new Set();
  for (let i = 0; i < t.length - 2; i++) out.add(t.slice(i, i + 3));
  return out;
}
// Dice coefficient on character trigrams, 0..1.
function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const A = trigrams(a), B = trigrams(b);
  let common = 0;
  for (const g of A) if (B.has(g)) common++;
  return (2 * common) / (A.size + B.size);
}

// ---- Universe ----
let index = null; // { rows, byNorm: Map, byTicker: Map, byGram: Map<gram, rowIdx[]> , at }
async function loadIndex() {
  if (index && Date.now() - index.at < 10 * 60 * 1000) return index;
  await ensureTables();
  const rows = await adb.many("SELECT ticker, cik, name, name_norm, exchange, is_etf FROM securities");
  const byNorm = new Map(), byTicker = new Map(), byGram = new Map();
  rows.forEach((r, i) => {
    byTicker.set(r.ticker, r);
    // Several share classes share a name; prefer the shortest ticker (GOOGL over GOOGL-like oddities).
    const prev = byNorm.get(r.name_norm);
    if (!prev || r.ticker.length < prev.ticker.length) byNorm.set(r.name_norm, r);
    for (const g of trigrams(r.name_norm)) { let l = byGram.get(g); if (!l) byGram.set(g, (l = [])); l.push(i); }
  });
  index = { rows, byNorm, byTicker, byGram, at: Date.now() };
  return index;
}
function resetIndex() { index = null; }

// Top candidates for a normalized name. Only rows sharing trigrams are scored.
async function candidates(norm, limit = 5) {
  const ix = await loadIndex();
  const hits = new Map();
  for (const g of trigrams(norm)) for (const i of ix.byGram.get(g) || []) hits.set(i, (hits.get(i) || 0) + 1);
  const scored = [];
  for (const i of hits.keys()) {
    const r = ix.rows[i];
    const score = similarity(norm, r.name_norm);
    if (score >= SUGGEST) scored.push({ cik: r.cik, ticker: r.ticker, name: r.name, score: Math.round(score * 1000) / 1000 });
  }
  scored.sort((a, b) => b.score - a.score || a.ticker.length - b.ticker.length);
  // One row per company (share classes share a CIK)
  const seen = new Set(), out = [];
  for (const c of scored) { const k = c.cik || c.ticker; if (seen.has(k)) continue; seen.add(k); out.push(c); if (out.length >= limit) break; }
  return out;
}

// name -> { ticker, cik, name, confidence, method, status, aliasId } (ticker null when unknown
// or waiting for review). `source` labels where the name came from, for the review queue.
// `ticker` is an optional hint from the source (e.g. a congress report that names one).
async function match(rawName, { source = "", ticker: hint = null, queue = true } = {}) {
  const norm = normalize(rawName);
  if (!norm) return { ticker: null, cik: null, confidence: 0, method: "empty", status: null };
  await ensureTables();
  const existing = await adb.one("SELECT * FROM security_aliases WHERE alias_norm = ?", [norm]);
  if (existing && existing.status !== "pending") {
    if (queue) await adb.run("UPDATE security_aliases SET seen = seen + 1 WHERE id = ?", [existing.id]);
    if (existing.status === "rejected") return { ticker: null, cik: null, confidence: 0, method: "rejected", status: "rejected", aliasId: existing.id };
    return { ticker: existing.ticker, cik: existing.cik, confidence: existing.confidence, method: existing.method, status: existing.status, aliasId: existing.id };
  }
  const ix = await loadIndex();
  let hit = null, method = null, confidence = 0;
  const h = hint && ix.byTicker.get(String(hint).toUpperCase().replace(".", "-"));
  if (h && similarity(norm, h.name_norm) >= SUGGEST) { hit = h; method = "ticker"; confidence = 1; }
  else if (ix.byNorm.has(norm)) { hit = ix.byNorm.get(norm); method = "exact"; confidence = 1; }
  let cands = null;
  if (!hit) {
    cands = await candidates(norm);
    if (cands[0] && cands[0].score >= AUTO && !(cands[1] && cands[1].score >= cands[0].score - 0.02)) {
      hit = ix.byTicker.get(cands[0].ticker); method = "fuzzy"; confidence = cands[0].score;
    }
  }
  if (hit) {
    if (queue) await upsertAlias({ norm, rawName, source, cik: hit.cik, ticker: hit.ticker, confidence, method, status: "auto" });
    return { ticker: hit.ticker, cik: hit.cik, name: hit.name, confidence, method, status: "auto" };
  }
  if (queue) {
    const id = await upsertAlias({ norm, rawName, source, cik: null, ticker: null, confidence: cands[0]?.score || 0, method: "pending", status: "pending", candidates: cands });
    return { ticker: null, cik: null, confidence: 0, method: "pending", status: "pending", aliasId: id, candidates: cands };
  }
  return { ticker: null, cik: null, confidence: 0, method: "none", status: null, candidates: cands };
}

async function upsertAlias({ norm, rawName, source, cik, ticker, confidence, method, status, candidates: cands = null }) {
  const row = await adb.one(`INSERT INTO security_aliases (alias_norm, alias_raw, source, cik, ticker, confidence, method, status, candidates)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (alias_norm) DO UPDATE SET seen = security_aliases.seen + 1,
      candidates = COALESCE(excluded.candidates, security_aliases.candidates)
    RETURNING id`,
    [norm, String(rawName).slice(0, 300), source, cik, ticker, confidence, method, status, cands ? JSON.stringify(cands) : null]);
  return row.id;
}

// ---- Review queue ----
async function queue({ status = "pending", limit = 100 } = {}) {
  await ensureTables();
  const rows = await adb.many(`SELECT a.*, m.name AS reviewer FROM security_aliases a LEFT JOIN members m ON m.id = a.reviewed_by
      WHERE a.status = ? ORDER BY ${status === "pending" ? "a.seen DESC, a.id" : "a.reviewed_at DESC NULLS LAST, a.id DESC"} LIMIT ?`, [status, limit]);
  return rows.map((r) => ({ ...r, candidates: r.candidates ? JSON.parse(r.candidates) : [] }));
}

async function counts() {
  await ensureTables();
  const by = Object.fromEntries((await adb.many("SELECT status, COUNT(*) AS n FROM security_aliases GROUP BY status")).map((r) => [r.status, r.n]));
  let securities = 0;
  try { await ensureTables(); securities = (await adb.one("SELECT COUNT(*) AS n FROM securities")).n; } catch { /* no warehouse */ }
  return { pending: by.pending || 0, confirmed: by.confirmed || 0, rejected: by.rejected || 0, auto: by.auto || 0, securities };
}

async function confirm(id, ticker, memberId) {
  await ensureTables();
  const a = await adb.one("SELECT * FROM security_aliases WHERE id = ?", [id]);
  if (!a) throw Object.assign(new Error("No such name."), { status: 404, expose: true });
  const s = (await loadIndex()).byTicker.get(String(ticker || "").toUpperCase());
  if (!s) throw Object.assign(new Error("That ticker isn't in the security list."), { status: 400, expose: true });
  await adb.run("UPDATE security_aliases SET status = 'confirmed', method = 'member', cik = ?, ticker = ?, confidence = 1, reviewed_by = ?, reviewed_at = ? WHERE id = ?",
    [s.cik, s.ticker, memberId, sqlNow(), id]);
  return adb.one("SELECT * FROM security_aliases WHERE id = ?", [id]);
}

async function reject(id, memberId) {
  await ensureTables();
  const r = await adb.run("UPDATE security_aliases SET status = 'rejected', cik = NULL, ticker = NULL, reviewed_by = ?, reviewed_at = ? WHERE id = ?", [memberId, sqlNow(), id]);
  if (!r.changes) throw Object.assign(new Error("No such name."), { status: 404, expose: true });
  return adb.one("SELECT * FROM security_aliases WHERE id = ?", [id]);
}

// Undo a review: back to the queue.
async function reopen(id) {
  await ensureTables();
  const r = await adb.run("UPDATE security_aliases SET status = 'pending', method = 'pending', cik = NULL, ticker = NULL, reviewed_by = NULL, reviewed_at = NULL WHERE id = ?", [id]);
  if (!r.changes) throw Object.assign(new Error("No such name."), { status: 404, expose: true });
}

// Ticker or name search over the master list, for the review page's "pick another" box.
async function search(q, limit = 8) {
  const s = String(q || "").trim();
  if (!s) return [];
  const ix = await loadIndex();
  const t = ix.byTicker.get(s.toUpperCase());
  const out = t ? [{ ticker: t.ticker, cik: t.cik, name: t.name, score: 1 }] : [];
  for (const c of await candidates(normalize(s), limit)) if (!out.some((o) => o.ticker === c.ticker)) out.push(c);
  return out.slice(0, limit);
}

// ---- Loading the master list ----
// SEC company_tickers_exchange.json: { fields: ["cik","name","ticker","exchange"], data: [[...], ...] }
function parseSecExchange(json) {
  const f = json?.fields || [];
  const col = (k) => f.indexOf(k);
  const [ci, ni, ti, ei] = [col("cik"), col("name"), col("ticker"), col("exchange")];
  if ([ci, ni, ti].some((i) => i < 0)) throw new Error("Unexpected SEC ticker file layout");
  return (json.data || []).filter((r) => r[ti] && r[ni]).map((r) => ({
    ticker: String(r[ti]).toUpperCase(), cik: String(r[ci]).padStart(10, "0"), name: String(r[ni]), exchange: r[ei] || null,
  }));
}

// Nasdaq Trader symbol directory (nasdaqlisted.txt / otherlisted.txt): pipe-delimited with a
// header row and a trailing "File Creation Time" line. Returns [{ ticker, name, isEtf, exchange }],
// skipping test issues.
function parseNasdaqTrader(text, { exchange = null } = {}) {
  const lines = String(text || "").split(/\r?\n/).filter((l) => l && !/^File Creation Time/i.test(l));
  if (!lines.length) return [];
  const head = lines[0].split("|").map((h) => h.trim());
  const at = (k) => head.indexOf(k);
  const sym = at("Symbol") >= 0 ? at("Symbol") : at("ACT Symbol");
  const nm = at("Security Name"), etf = at("ETF"), test = at("Test Issue"), ex = at("Exchange");
  if (sym < 0 || nm < 0) throw new Error("Unexpected Nasdaq Trader file layout");
  const EX = { A: "NYSE American", N: "NYSE", P: "NYSE Arca", Z: "Cboe BZX", V: "IEX" };
  return lines.slice(1).map((l) => l.split("|")).filter((c) => c[sym] && (test < 0 || c[test] !== "Y")).map((c) => ({
    ticker: c[sym].trim().toUpperCase().replace(/[.$]/g, "-"), name: c[nm].trim(), isEtf: etf >= 0 && c[etf] === "Y",
    exchange: exchange || (ex >= 0 ? EX[c[ex]] || c[ex] : null),
  }));
}

// Replaces the securities table with the merged lists. SEC rows carry CIKs; Nasdaq Trader adds ETFs
// and the ETF flag. Returns the number of rows written.
async function load({ sec = [], nasdaq = [] }) {
  await ensureTables();
  const now = new Date().toISOString();
  const merged = new Map();
  for (const r of sec) merged.set(r.ticker, { ticker: r.ticker, cik: r.cik, name: r.name, exchange: r.exchange, is_etf: 0, source: "sec" });
  for (const r of nasdaq) {
    const m = merged.get(r.ticker);
    if (m) { m.is_etf = r.isEtf ? 1 : 0; m.exchange = m.exchange || r.exchange; }
    else merged.set(r.ticker, { ticker: r.ticker, cik: null, name: r.name.replace(/\s+-\s+.*$/, ""), exchange: r.exchange, is_etf: r.isEtf ? 1 : 0, source: "nasdaqtrader" });
  }
  if (merged.size < 1000 && !process.env.SECMASTER_ALLOW_SMALL) throw new Error(`Only ${merged.size} securities parsed; keeping the old list`);
  const list = [...merged.values()].map((r) => [r.ticker, r.cik, r.name, normalize(r.name), r.exchange, r.is_etf, r.source, now]);
  await adb.tx(async (t) => {
    await t.run("DELETE FROM securities");
    // Multi-row inserts (500 rows per statement) keep the transaction short on a remote database.
    for (let i = 0; i < list.length; i += 500) {
      const chunk = list.slice(i, i + 500);
      await t.run(`INSERT INTO securities (ticker, cik, name, name_norm, exchange, is_etf, source, updated_at) VALUES ${chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}`, chunk.flat());
    }
  });
  resetIndex();
  return merged.size;
}

module.exports = { normalize, similarity, candidates, match, queue, counts, confirm, reject, reopen, search, load, parseSecExchange, parseNasdaqTrader, ensureTables, resetIndex, AUTO, SUGGEST };
