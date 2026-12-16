process.env.FINVIZ_MIN_INTERVAL_MS = process.env.FINVIZ_MIN_INTERVAL_MS || "5"; // tests: do not wait the real 5 s between Finviz calls
require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const express = require("express");
const adb = require("../lib/db");
const screen = require("../lib/data/screen");

const rows = Array.from({ length: 12 }, (_, i) => ({ symbol: `T${String(i).padStart(2, "0")}`, name: `Co ${i}`, marketCap: (i + 1) * 1e9, price: 10 + i, source: "finviz", as_of: new Date().toISOString(), license: i % 4 === 3 ? "redistributable" : "internal" }));

test.before(async () => { await require("../lib/db/bootstrap").bootstrap(); await screen.saveSnapshot(rows); });

test("runScreen: offset pages the sorted rows and returns total, matched, offset, limit", async () => {
  const a = await screen.runScreen({ limit: 5, offset: 0 });
  const b = await screen.runScreen({ limit: 5, offset: 5 });
  const c = await screen.runScreen({ limit: 5, offset: 10 });
  assert.deepStrictEqual([a.total, a.matched, a.offset, a.limit], [12, 12, 0, 5]);
  assert.deepStrictEqual([a.rows[0].symbol, b.rows[0].symbol, c.rows.length], ["T11", "T06", 2]);
  assert.strictEqual(new Set([...a.rows, ...b.rows, ...c.rows].map((r) => r.symbol)).size, 12);
});

test("runScreen: the keep (license) filter runs before paging so counts and rows agree", async () => {
  const keep = (r) => r.license === "redistributable";   // 3 rows
  const out = await screen.runScreen({ limit: 2, offset: 2, keep });
  assert.deepStrictEqual([out.total, out.matched, out.offset, out.rows.length], [3, 3, 2, 1]);
  const first = await screen.runScreen({ limit: 2, offset: 0, keep });
  assert.ok(first.rows.every((r) => r.license === "redistributable") && first.rows.length === 2);
});

test("GET /api/data/screen honours offset and limit (signed in)", async () => {
  const { startServer } = require("./helpers");
  const s = await startServer({ shareDb: true });
  try {
    await s.api("/api/auth/session", { auth: true });
    for (const r of rows) await s.dbRun("INSERT INTO screen_snapshot (symbol, payload, source, as_of, license) VALUES (?, ?, ?, ?, ?) ON CONFLICT (symbol) DO NOTHING", [r.symbol, JSON.stringify(r), r.source, r.as_of, r.license]);
    const p1 = await s.api("/api/data/screen?limit=5&offset=0", { auth: true });
    const p3 = await s.api("/api/data/screen?limit=5&offset=10", { auth: true });
    assert.strictEqual(p1.status, 200);
    assert.deepStrictEqual([p1.body.total, p1.body.matched, p1.body.offset, p1.body.limit, p1.body.rows.length], [12, 12, 0, 5, 5]);
    assert.deepStrictEqual([p3.body.offset, p3.body.rows.length], [10, 2]);
    assert.strictEqual((await s.api("/api/data/screen?limit=9999&offset=-4", { auth: true })).body.limit, 500);
  } finally { await s.stop?.(); }
});
