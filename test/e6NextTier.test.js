// E6 next tier: data trust (FD-23), peer valuation (FD-13), sector peers in Compare, smart-money convergence (FD-15),
// thesis KPI drift (FD-18), Fama-French (FD-3), agent memory browser (FD-35), learning paths (FD-27).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

// The in-process collector test writes to its own throwaway database, never data/pif.db.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pif-e6-"));
process.env.DB_PATH = path.join(dir, "e6.db");
process.env.COLLECTORS = "off";
const { startServer } = require("./helpers");
const trust = require("../lib/trust");
const model = require("../lib/factorModel");
const { pickPeers } = require("../lib/peers");
const { converge } = require("../lib/convergence");
const { driftRow } = require("../lib/kpiDrift");
const lp = require("../lib/learnPaths");

// Minimal zip with one deflated file, as Ken French's downloads are.
function zip(name, text) {
  const data = zlib.deflateRawSync(Buffer.from(text)), nm = Buffer.from(name);
  const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(text.length, 22); lh.writeUInt16LE(nm.length, 26);
  const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(text.length, 24); cd.writeUInt16LE(nm.length, 28); cd.writeUInt32LE(0, 42);
  const body = Buffer.concat([lh, nm, data]);
  const cdr = Buffer.concat([cd, nm]);
  const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(1, 8); e.writeUInt16LE(1, 10); e.writeUInt32LE(cdr.length, 12); e.writeUInt32LE(body.length, 16);
  return Buffer.concat([body, cdr, e]);
}

test("trust.classify: fresh, stale and missing; a missing date is never fresh", () => {
  const now = Date.parse("2026-12-09T12:00:00Z");
  assert.equal(trust.classify("2026-12-08", 4 * 864e5, now), "fresh");
  assert.equal(trust.classify("2026-11-20", 4 * 864e5, now), "stale");
  assert.equal(trust.classify("2026-12-09 10:00:00", 36e5, now), "stale");
  assert.equal(trust.classify(null, 1e9, now), "missing");
  assert.equal(trust.classify("not a date", 1e9, now), "missing");
  assert.deepEqual(trust.summarize([{ state: "fresh" }, { state: "stale" }, { state: "missing" }, { state: "fresh" }]), { fresh: 2, stale: 1, missing: 1, total: 4 });
});

test("Ken French files: zip, CSV parsing, and the collector stores both series (stubbed fetch)", async () => {
  const ff3 = ["Daily Factors", "", ",Mkt-RF,SMB,HML,RF", "20261203,    0.50,   -0.10,    0.20,   0.016", "20261204,   -1.00,    0.30,   -0.20,   0.016", "20150101,   9.99,    9.99,    9.99,   0.001", "", "Copyright 2026 Kenneth R. French"].join("\r\n");
  const mom = ["Momentum", ",Mom   ", "20261203,    0.40", "20261204,   -0.30"].join("\r\n");
  assert.deepEqual(model.parseFrenchCsv(ff3, 4).map((r) => r.day), ["2026-12-03", "2026-12-04", "2015-01-01"]);
  assert.equal(model.unzipFirst(zip("a.csv", mom)).toString(), mom);
  const calls = [];
  const fetchImpl = async (url) => { calls.push(url); const buf = zip("f.csv", url.includes("Momentum") ? mom : ff3); return { ok: true, status: 200, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) }; };
  const { collect } = require("../lib/collectors/frenchFactors");
  const out = await collect({ fetchImpl, now: new Date("2026-12-09T00:00:00Z") });
  assert.equal(calls.length, 2);
  assert.equal(out.asOf, "2026-12-04");
  assert.equal(out.rows, 4); // the 2015 row is older than the cache window
  const { factors, asOf } = await model.loadFactors();
  assert.equal(factors.length, 2);
  assert.equal(factors[0].mom, 0.4); assert.equal(factors[1].hml, -0.2);
  assert.ok(asOf);
  const again = await collect({ fetchImpl, now: new Date("2026-12-09T00:00:00Z") }); // idempotent
  assert.equal(again.rows, 4);
  assert.equal(Number((await require("../lib/db").one("SELECT COUNT(*) AS n FROM factor_returns")).n), 4);
});

function synthetic(n = 60, betas = { m: 1.2, s: 0.3, h: -0.2, u: 0.1 }, alphaDaily = 0.0002) {
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  const factors = [], series = [{ date: "2026-01-01", index: 100 }];
  const d0 = Date.parse("2026-01-01T12:00:00Z");
  for (let i = 1; i <= n; i++) {
    const day = new Date(d0 + i * 864e5).toISOString().slice(0, 10);
    const f = { day, mkt_rf: rnd() * 3, smb: rnd() * 2, hml: rnd() * 2, rf: 0.01, mom: rnd() * 2 };
    factors.push(f);
    const r = f.rf / 100 + alphaDaily + betas.m * f.mkt_rf / 100 + betas.s * f.smb / 100 + betas.h * f.hml / 100 + betas.u * f.mom / 100 + rnd() * 1e-5;
    series.push({ date: day, index: series.at(-1).index * (1 + r) });
  }
  return { factors, series };
}

test("regress recovers known betas, alpha and a high R-squared; labels the window", () => {
  const { factors, series } = synthetic();
  const r = model.regress(series, factors);
  assert.equal(r.ok, true);
  assert.equal(r.model, "Fama-French 3 factors plus momentum");
  const b = Object.fromEntries(r.betas.map((x) => [x.name, x.beta]));
  assert.ok(Math.abs(b.Market - 1.2) < 0.03, String(b.Market));
  assert.ok(Math.abs(b["Size (SMB)"] - 0.3) < 0.03 && Math.abs(b["Value (HML)"] + 0.2) < 0.03 && Math.abs(b.Momentum - 0.1) < 0.03);
  assert.ok(r.r2 > 0.99);
  assert.ok(Math.abs(r.alpha.perPeriod - 0.0002) < 0.0003);
  assert.equal(r.window.from, "2026-01-01"); assert.equal(r.observations, 60);
  assert.equal(model.regress(series, factors, { momentum: false }).betas.length, 3);
});

test("regress is honest when there is too little data or no factors", () => {
  const { factors, series } = synthetic(10);
  assert.equal(model.regress(series, factors).ok, false);
  assert.match(model.regress(series, factors).reason, /need 30/);
  assert.match(model.regress(series, []).reason, /No factor data/);
  const late = synthetic(40); // factor data ends before the newest snapshots: those are dropped and counted
  const r = model.regress([...late.series, { date: "2027-01-01", index: 200 }], late.factors);
  assert.equal(r.droppedAfterFactorData, 1);
});

test("peer picks: same sector, nearest by cap, no share-class twin, 4 to 6, EV/EBITDA reported unavailable", () => {
  const rows = [{ symbol: "GOOGL", sector: "Tech", industry: "Internet", marketCap: 2e12, pe: 25, ps: 6 }, { symbol: "GOOG", sector: "Tech", industry: "Internet", marketCap: 2e12, pe: 25, ps: 6 }];
  for (let i = 1; i <= 8; i++) rows.push({ symbol: `T${i}`, name: `Tech ${i}`, sector: "Tech", industry: i < 3 ? "Internet" : "Chips", marketCap: i * 1e11, pe: i % 3 ? 10 + i : -5, ps: i, salesGrowthQoq: i, epsGrowthNextYear: 2 * i });
  rows.push({ symbol: "ENR", sector: "Energy", marketCap: 2e12, pe: 9, ps: 1 });
  const r = pickPeers(rows, "GOOGL");
  assert.equal(r.ok, true); assert.equal(r.basis, "sector");
  assert.ok(r.peers.length >= 4 && r.peers.length <= 6);
  assert.ok(!r.peers.some((p) => ["GOOG", "GOOGL", "ENR"].includes(p.symbol)));
  assert.equal(r.peers[0].symbol, "T8"); // nearest by market cap
  assert.ok(r.peers.every((p) => p.evEbitda === null) && r.unavailable[0].field === "evEbitda");
  assert.ok(r.peers.filter((p) => p.pe === null).length >= 1, "a negative P/E is left blank, not shown");
  assert.equal(pickPeers(rows, "ENR").ok, false);
  assert.equal(pickPeers(rows, "ZZZZ").ok, false);
  assert.equal(pickPeers(rows.filter((x) => !/^T[3-8]$/.test(x.symbol)), "GOOGL", {}).ok, false, "fewer than four peers");
});

test("convergence: two agreeing sources are listed with evidence; one source or a tie is not; dissent is flagged", () => {
  const ev = (o) => ({ filed_date: "2026-12-01", event_date: "2026-11-28", amount: 1000, license: "redistributable", ...o });
  const rows = converge({
    events: [
      ev({ ticker: "AAA", kind: "insider", direction: "buy", actor: "CEO" }), ev({ ticker: "AAA", kind: "insider", direction: "buy", actor: "CFO" }),
      ev({ ticker: "AAA", kind: "congress", direction: "buy", actor: "Rep X", license: "internal" }),
      ev({ ticker: "BBB", kind: "insider", direction: "buy", actor: "CEO" }),
      ev({ ticker: "CCC", kind: "insider", direction: "sell", actor: "CEO" }), ev({ ticker: "CCC", kind: "congress", direction: "sell", actor: "Rep Y", license: "internal" }),
      ev({ ticker: "DDD", kind: "insider", direction: "buy", actor: "A" }), ev({ ticker: "DDD", kind: "congress", direction: "sell", actor: "B", license: "internal" }),
    ],
    thirteenf: [{ symbol: "AAA", period: "2026-09-30", buyers: 30, sellers: 10, netPct: 0.5, reported: 100 }, { symbol: "BBB", period: "2026-09-30", buyers: 20, sellers: 5, netPct: 0.6, reported: 90 }, { symbol: "EEE", period: "2026-09-30", buyers: 2, sellers: 1, netPct: 0.33, reported: 10 }],
  });
  assert.deepEqual(rows.map((r) => `${r.symbol}:${r.direction}`), ["AAA:buy", "CCC:sell", "BBB:buy"]);
  assert.deepEqual(rows[0].sources.sort(), ["congress", "insider", "thirteenf"]);
  assert.equal(rows[0].internalEvidence, true);
  assert.equal(rows[2].internalEvidence, false);
  assert.ok(rows[0].evidence.length === 4 && rows[0].evidence.every((e) => e.direction === "buy"));
  assert.ok(!rows.some((r) => r.symbol === "DDD" || r.symbol === "EEE"), "split sources and tiny 13F samples do not count");
});

test("KPI drift: breached, near, drifting, stale and no reading", () => {
  const now = Date.parse("2026-12-09T12:00:00Z");
  const p = (kpi, lastValue) => ({ id: 1, text: "Growth holds", kpi: { metric: "fundamentals.revenueGrowthYoY", ...kpi }, lastValue, status: "intact" });
  const chk = (value, createdAt = "2026-12-08 22:00:00") => ({ value, createdAt, evidence: "[]" });
  const f = (kpi, v, prev, at) => driftRow({ pillar: p(kpi, v), symbol: "AAA", last: chk(v, at), prev: prev == null ? null : chk(prev), now });
  assert.equal(f({ op: ">=", value: 0.1 }, 0.05).flag, "breached");
  assert.equal(f({ op: ">=", value: 0.1 }, 0.105).flag, "near");
  const d = f({ op: ">=", value: 0.1 }, 0.12, 0.16);
  assert.equal(d.flag, "drifting"); assert.equal(d.trend, "toward_line");
  assert.equal(f({ op: ">=", value: 0.1 }, 0.3, 0.2).flag, "on_track");
  assert.equal(f({ op: ">=", value: 0.1 }, 0.3, 0.2, "2026-11-01 00:00:00").flag, "stale");
  const none = driftRow({ pillar: p({ op: ">=", value: 0.1 }, null), symbol: "AAA", last: null, prev: null, now });
  assert.equal(none.flag, "no_reading");
  assert.match(none.expected, /0\.1|10/);
});

test("learning paths use real lessons and summarize progress in order", () => {
  const ids = [...fs.readFileSync(path.join(__dirname, "../public/learnContent.js"), "utf8").matchAll(/^\s+id: "(\w+)", title:/gm)].map((m) => m[1]);
  assert.ok(ids.length >= 8);
  for (const id of lp.ALL_LESSONS) assert.ok(ids.includes(id), id);
  const s = lp.summarize(lp.pathById("first-pitch"), ["paper"]);
  assert.equal(s.done, 1); assert.equal(s.next, "pitch"); assert.deepEqual(s.lessons.map((l) => l.order), [1, 2, 3]);
});

test("E6 API: sign-in required everywhere; regression, memory browser (admin delete is logged), paths, trust", async () => {
  const s = await startServer({ shareDb: true });
  try {
    for (const p of ["/api/trust", "/api/peers/AAPL", "/api/signals/convergence", "/api/thesis-drift", "/api/fama-french", "/api/agent-memory", "/api/learn/paths"]) {
      assert.equal((await s.api(p)).status, 401, p);
    }
    assert.equal((await s.api("/api/agent-memory/memory/1", { method: "DELETE" })).status, 401);
    const ann = await s.createMember("AnnE6");

    // data trust: every item has a state and a source; nothing without a date is fresh
    const t = await s.api("/api/trust", { member: ann.cookie });
    assert.equal(t.status, 200);
    assert.ok(t.body.items.length >= 8);
    for (const i of t.body.items) { assert.ok(["fresh", "stale", "missing"].includes(i.state), i.key); assert.ok(i.source, i.key); if (!i.asOf) assert.notEqual(i.state, "fresh", i.key); }
    assert.equal(t.body.items.find((i) => i.key === "congress").license, "internal");
    assert.equal(t.body.items.find((i) => i.key === "factors").state, "missing");

    // peers: no stored universe, so an honest reason
    const pe = await s.api("/api/peers/AAPL", { member: ann.cookie });
    assert.equal(pe.status, 200); assert.equal(pe.body.ok, false); assert.match(pe.body.reason, /not in the stored/);
    assert.equal((await s.api("/api/peers/not%20a%20ticker", { member: ann.cookie })).status, 400);
    assert.equal((await s.api("/api/signals/convergence?days=30", { member: ann.cookie })).body.windowDays, 30);
    assert.equal((await s.api("/api/thesis-drift", { member: ann.cookie })).status, 200);

    // Fama-French: nothing stored -> honest; seeded factors and NAV -> betas, alpha, R-squared
    const none = await s.api("/api/fama-french", { member: ann.cookie });
    assert.equal(none.body.ok, false);
    const { factors, series } = synthetic(45);
    for (const f of factors) await s.dbRun("INSERT INTO factor_returns (day, series, mkt_rf, smb, hml, rf, mom, source, as_of) VALUES (?, 'ff3', ?, ?, ?, ?, NULL, 'Kenneth R. French Data Library', '2026-03-01T00:00:00Z')", [f.day, f.mkt_rf, f.smb, f.hml, f.rf]);
    for (const f of factors) await s.dbRun("INSERT INTO factor_returns (day, series, mom, source, as_of) VALUES (?, 'mom', ?, 'Kenneth R. French Data Library', '2026-03-01T00:00:00Z')", [f.day, f.mom]);
    for (const p of series) await s.dbRun("INSERT INTO nav_history (date, totalValue, cash, netFlow) VALUES (?, ?, 0, 0)", [p.date, p.index * 1000]);
    const ff = await s.api("/api/fama-french", { member: ann.cookie });
    assert.equal(ff.body.ok, true, JSON.stringify(ff.body));
    assert.ok(Math.abs(ff.body.betas[0].beta - 1.2) < 0.05);
    assert.ok(ff.body.r2 > 0.98);
    assert.equal(ff.body.window.from, "2026-01-01");
    assert.equal(ff.body.source, "Kenneth R. French Data Library");

    // memory browser: read-only for members, admin delete is logged
    const agent = await s.dbRun("INSERT INTO agents (slug, name, kind, workflow) VALUES ('e6bot', 'E6 Bot', 'builtin', 'ask')");
    const mem = await s.dbRun("INSERT INTO agent_memory (scope, scopeKey, kind, text, createdByAgent) VALUES ('symbol', 'AAPL', 'fact', 'E6 remembered fact', ?)", [agent.lastInsertRowid]);
    const priv = await s.dbRun("INSERT INTO agent_memory (scope, scopeKey, kind, text) VALUES ('member', '9999', 'preference', 'someone elses private note')");
    const msg = await s.dbRun("INSERT INTO agent_messages (kind, topic, symbol, payload) VALUES ('finding', 'risk', 'AAPL', '{\"x\":1}')");

    await s.api("/api/agent-memory", { member: ann.cookie }); // warm-up read: a row written by dbRun may not show to the server on its first read (libsql)
    const list = await s.api("/api/agent-memory?q=remembered", { member: ann.cookie });
    assert.equal(list.status, 200); assert.equal(list.body.rows.length, 1); assert.equal(list.body.canDelete, false);
    assert.equal(list.body.rows[0].agent, "E6 Bot");
    assert.ok(!(await s.api("/api/agent-memory?q=private", { member: ann.cookie })).body.rows.length, "other members' private entries stay hidden");
    assert.equal((await s.api("/api/agent-memory?table=blackboard", { member: ann.cookie })).body.rows.length, 1);
    assert.equal((await s.api(`/api/agent-memory/memory/${mem.lastInsertRowid}`, { method: "DELETE", member: ann.cookie })).status, 403);
    assert.equal((await s.api(`/api/agent-memory/memory/${priv.lastInsertRowid}`, { method: "DELETE", auth: true })).status, 403);
    assert.equal((await s.api("/api/agent-memory/bogus/1", { method: "DELETE", auth: true })).status, 400);
    assert.equal((await s.api(`/api/agent-memory/memory/${mem.lastInsertRowid}`, { method: "DELETE", auth: true })).status, 200);
    assert.equal((await s.api(`/api/agent-memory/memory/${mem.lastInsertRowid}`, { method: "DELETE", auth: true })).status, 404);
    assert.equal((await s.api(`/api/agent-memory/blackboard/${msg.lastInsertRowid}`, { method: "DELETE", auth: true })).status, 200);
    const log = (await s.api("/api/activity", { member: ann.cookie })).body.find((r) => r.action === "agentMemory.delete" && r.detail.table === "memory");
    assert.ok(log, "the delete is logged");
    assert.equal(log.memberName, "Test Admin");
    assert.equal(log.detail.text, "E6 remembered fact");

    // learning paths: per-member progress, admin sees everyone
    let lpr = await s.api("/api/learn/paths", { member: ann.cookie });
    assert.equal(lpr.body.paths[0].done, 0); assert.equal(lpr.body.members, undefined);
    assert.equal((await s.api("/api/learn/paths/start/fund", { method: "PUT", member: ann.cookie, body: { done: true } })).status, 200);
    assert.equal((await s.api("/api/learn/paths/start/nope", { method: "PUT", member: ann.cookie, body: { done: true } })).status, 400);
    assert.equal((await s.api("/api/learn/paths/nope/fund", { method: "PUT", member: ann.cookie, body: { done: true } })).status, 404);
    lpr = await s.api("/api/learn/paths", { member: ann.cookie });
    assert.equal(lpr.body.paths[0].done, 1); assert.equal(lpr.body.paths[0].next, "company");
    const adm = await s.api("/api/learn/paths", { auth: true });
    assert.equal(adm.body.paths[0].done, 0, "progress is per member");
    assert.equal(adm.body.members.find((m) => m.name === "AnnE6").paths.start, 1);
    await s.api("/api/learn/paths/start/fund", { method: "PUT", member: ann.cookie, body: { done: false } });
    assert.equal((await s.api("/api/learn/paths", { member: ann.cookie })).body.paths[0].done, 0);
  } finally { await s.stop(); }
});
