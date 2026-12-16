// PR 6: UI bug batch. What-if "[object Object]" body, ticker search ranking, section timeouts, review pack budget, prefs.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { jsonBody, api, skeleton } from "../public/shared.js";
import { matchRank, rankRows, researchHref } from "../public/ui/tickerRank.js";

const require = createRequire(import.meta.url);
const { startServer } = require("./helpers");

test("jsonBody encodes plain objects and arrays, leaves strings and other bodies alone", () => {
  assert.equal(jsonBody({ trades: [{ symbol: "GOOGL", side: "sell", shares: 16, price: null }] }), '{"trades":[{"symbol":"GOOGL","side":"sell","shares":16,"price":null}]}');
  assert.equal(jsonBody([1, 2]), "[1,2]");
  assert.equal(jsonBody('{"a":1}'), '{"a":1}');
  assert.equal(jsonBody(undefined), undefined);
  assert.equal(jsonBody(null), null);
  const fd = new FormData();
  assert.equal(jsonBody(fd), fd);
});

test("api() sends an object body as JSON (the what-if call posted \"[object Object]\")", async () => {
  const real = globalThis.fetch;
  let seen;
  globalThis.fetch = async (url, init) => { seen = { url, init }; return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }); };
  try {
    await api("/api/portfolio/whatif", { method: "POST", body: { trades: [{ symbol: "GOOGL", side: "sell", shares: 16, price: null }] } });
    assert.equal(typeof seen.init.body, "string");
    assert.deepEqual(JSON.parse(seen.init.body), { trades: [{ symbol: "GOOGL", side: "sell", shares: 16, price: null }] });
    // an already-stringified body is not encoded twice
    await api("/api/prefs", { method: "PUT", body: JSON.stringify({ a: 1 }) });
    assert.equal(seen.init.body, '{"a":1}');
  } finally { globalThis.fetch = real; }
});

test("api() GETs carry a timeout signal; a timeout becomes a plain error with code timeout", async () => {
  const real = globalThis.fetch;
  let signal;
  const hadWindow = "window" in globalThis;
  if (!hadWindow) globalThis.window = {};
  globalThis.fetch = async (url, init) => { signal = init.signal; throw Object.assign(new Error("aborted"), { name: "TimeoutError" }); };
  try {
    await assert.rejects(api("/api/slow-thing"), (e) => e.code === "timeout" && /too long/.test(e.message));
    assert.ok(signal, "GET has an abort signal");
    await assert.rejects(api("/api/slow-post", { method: "POST", body: {} }), (e) => e.code === "timeout");
  } finally { globalThis.fetch = real; if (!hadWindow) delete globalThis.window; }
});

test("skeletons carry a visible loading caption", () => {
  const html = skeleton("rows", { label: "Loading filings" });
  assert.match(html, /skeleton-caption/);
  assert.match(html, /Loading filings/);
});

test("ticker ranking: exact symbol first, then prefix, then names; filters to what is typed", () => {
  const rows = [
    { symbol: "MUR", name: "Murphy Oil" },
    { symbol: "AMUN", name: "Mu Holdings" },
    { symbol: "MU", name: "Micron Technology", owned: true },
    { symbol: "NVDA", name: "NVIDIA" },
    { symbol: "MUSA", name: "Murphy USA" },
  ];
  const out = rankRows("mu", rows).map((r) => r.symbol);
  assert.equal(out[0], "MU");
  assert.ok(!out.includes("NVDA"), "non-matches are dropped");
  assert.ok(out.indexOf("MUR") < out.indexOf("AMUN"), "symbol prefix beats a substring");
  assert.equal(rankRows("googl", [{ symbol: "GOOG" }, { symbol: "GOOGL" }])[0].symbol, "GOOGL");
  assert.equal(rankRows("brk.b", [{ symbol: "BRK-B", name: "Berkshire" }])[0].symbol, "BRK-B");
  assert.equal(matchRank("", rows[0]), 0);
  assert.deepEqual(rankRows("zzz", rows), []);
  assert.equal(rankRows("micron", rows)[0].symbol, "MU", "company name works");
  assert.equal(rankRows("mu", [rows[2], rows[2]]).length, 1, "duplicates collapse");
});

test("search opens Overview unless a tab is named", () => {
  assert.equal(researchHref("googl"), "#/research/GOOGL/overview");
  assert.equal(researchHref("NVDA", "filings"), "#/research/NVDA/filings");
});

test("reports.capped gives up on a hung source; a stub one-pager keeps the position", async () => {
  const R = require("../lib/reports");
  const t0 = Date.now();
  assert.equal(await R.capped(() => new Promise(() => {}), "fallback", 30), "fallback");
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(await R.capped(async () => 5, "fallback", 500), 5);
  assert.equal(await R.capped(async () => { throw new Error("x"); }, "fallback", 500), "fallback");
  const stub = R.stubOnePager("ZQA", { rows: [{ symbol: "ZQA", shares: 3, price: 10, value: 30, weight: 0.1, totalCost: 24, name: "Zed" }] });
  assert.equal(stub.symbol, "ZQA");
  assert.equal(stub.position.shares, 3);
  assert.equal(stub.position.avgCost, 8);
  assert.match(stub.missing[0], /took too long/);
});

test("API: what-if with the client payload, researchTab pref, review pack", async () => {
  const s = await startServer({ shareDb: true, env: { PACK_ONEPAGER_MS: "20000" } });
  try {
    for (const p of (await s.api("/api/positions", { auth: true })).body) await s.api(`/api/positions/${p.id}`, { method: "DELETE", auth: true });
    for (const p of [{ symbol: "ZQA", shares: 100, lastPrice: 10, avgCost: 10, totalCost: 1000, marketValue: 1000 }, { symbol: "ZQB", shares: 50, lastPrice: 20, avgCost: 20, totalCost: 1000, marketValue: 1000 }])
      assert.equal((await s.api("/api/positions", { method: "POST", auth: true, body: p })).status, 201);

    // exactly what rebalance.js sends: price null when the box is empty, shares as a number
    const wi = await s.api("/api/portfolio/whatif", { method: "POST", auth: true, body: { trades: [{ symbol: "ZQA", side: "sell", shares: 16, price: null }] } });
    assert.equal(wi.status, 200, wi.text);
    assert.equal(wi.body.saved, false);

    // the research page saves the last tab it opened; it used to be rejected as an unknown key (error toast)
    const pref = await s.api("/api/prefs", { method: "PUT", auth: true, body: { researchTab: "filings" } });
    assert.equal(pref.status, 200, pref.text);
    assert.equal(pref.body.researchTab, "filings");
    assert.equal((await s.api("/api/prefs", { method: "PUT", auth: true, body: { researchTab: "nope" } })).status, 400);
    const cols = await s.api("/api/prefs", { method: "PUT", auth: true, body: { tableCols: { holdings: ["gain"] } } });
    assert.equal(cols.status, 200, cols.text);

    const pack = await s.api("/api/reports/pack", { auth: true });
    assert.equal(pack.status, 200, pack.text);
    assert.equal(pack.body.onePagers.length, 2);
    assert.deepEqual(pack.body.onePagers.map((o) => o.symbol).sort(), ["ZQA", "ZQB"]);
  } finally { await s.stop(); }
});
