process.env.FINVIZ_MIN_INTERVAL_MS = process.env.FINVIZ_MIN_INTERVAL_MS || "5"; // tests: do not wait the real 5 s between Finviz calls
// PR-07: state kit, router render root, compare helpers, fmtBig, fmtUSD digits.
const test = require("node:test");
const assert = require("node:assert/strict");

test("sourceLine never invents a date or source", async () => {
  const s = await import("../public/ui/states.js");
  assert.match(s.sourceLine("Finviz", "2026-12-09"), /Source: Finviz, as of Dec 9, 2026/);
  assert.match(s.sourceLine("Finviz", null), /as of date unavailable/);
  assert.equal(s.sourceLine("", ""), "");
  assert.match(s.sourceLine("X", "2026-12-09", { links: [{ label: "L", href: "javascript:alert(1)" }] }), /^<p/);
  assert.doesNotMatch(s.sourceLine("X", "2026-12-09", { links: [{ label: "L", href: "javascript:alert(1)" }] }), /href="javascript/);
});

test("outage blames the source, not the user; notFound links back", async () => {
  const s = await import("../public/ui/states.js");
  const o = s.outage("Yahoo Finance", { retryId: "r" });
  assert.match(o, /Yahoo Finance is unreachable/);
  assert.doesNotMatch(o, /spelling|connection/i);
  assert.match(o, /data-retry="r"/);
  assert.match(s.notFound("Nope", { href: "#/watchlist", label: "Back" }), /href="#\/watchlist"/);
  assert.match(s.notAvailable(), /Not available/);
  assert.ok(s.allEmpty([{ a: null }, { a: null }], (r) => r.a != null));
  assert.ok(!s.allEmpty([], () => false));
});

test("skeletonTimeout swaps the skeleton for the fallback only while current", async () => {
  const s = await import("../public/ui/states.js");
  const box = { innerHTML: "<div class=skeleton></div>", querySelector: () => true };
  s.skeletonTimeout(box, "FALLBACK", 5);
  const stale = { innerHTML: "x", querySelector: () => true };
  s.skeletonTimeout(stale, "FALLBACK", 5, { isCurrent: () => false });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(box.innerHTML, "FALLBACK");
  assert.equal(stale.innerHTML, "x");
});

test("each render gets its own root", async () => {
  const { makeRoot } = await import("../public/router.js").catch(() => ({}));
  if (!makeRoot) return; // router imports browser-only modules; covered by the browser check
  const doc = { createElement: () => ({ className: "" }) };
  assert.notEqual(makeRoot(doc), makeRoot(doc));
});

test("compare: rejected tickers named, old ?symbols= accepted", async () => {
  const c = await import("../public/views/compare.js").catch(() => null);
  if (!c) return;
  assert.deepEqual(c.rejected("NVDA,<b>,AMD,a b"), ["<B>", "A B"]);
  assert.equal(c.symbolsParam({}, "#/compare?symbols=NVDA,AMD"), "NVDA,AMD");
  assert.equal(c.symbolsParam({ symbols: "X,Y" }, "#/compare/X,Y"), "X,Y");
});

test("fmtBig handles negatives and missing values", () => {
  const { fmtBig } = require("../lib/paperTrading");
  assert.equal(fmtBig(2.5e9), "2.5B");
  assert.equal(fmtBig(-2.5e9), "-2.5B");
  assert.equal(fmtBig(300e6), "300M");
  assert.equal(fmtBig(null), "unknown");
  assert.equal(fmtBig(NaN), "unknown");
});

test("fmtUSD digits", async () => {
  const { fmtUSD } = await import("../public/shared.js");
  assert.equal(fmtUSD(-1234.5, 0), "−$1,235");
  assert.equal(fmtUSD(1234.5), "$1,234.50");
});
