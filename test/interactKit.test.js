// PR-14: palette verbs, recents, row-menu registry, and the ticker-card endpoint.
const test = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("./helpers");

test("parseVerb understands the palette verbs", async () => {
  const { parseVerb } = await import("../public/ui/verbs.js");
  assert.equal(parseVerb("pitch nvda").href, "#/pitches/new/NVDA");
  assert.equal(parseVerb("record trade NVDA").href, "#/transactions?symbol=NVDA");
  assert.equal(parseVerb("record trade NVDA").trade, true);
  assert.equal(parseVerb("alert NVDA 900").href, "#/research/NVDA/thesis?price=900");
  assert.equal(parseVerb("alert nvda").href, "#/research/NVDA/thesis");
  assert.equal(parseVerb("compare NVDA AMD").href, "#/compare/NVDA,AMD");
  assert.equal(parseVerb("compare nvda vs amd").href, "#/compare/NVDA,AMD");
  assert.equal(parseVerb("compare brk.b").href, "#/compare/BRK-B");
  assert.equal(parseVerb("compare NVDA").label, "Compare NVDA with…");
  const lists = ["Growth ideas", "Following"];
  const v = parseVerb("add nvda to growth", lists);
  assert.deepEqual([v.verb, v.symbol, v.list], ["add", "NVDA", "Growth ideas"]);
  assert.equal(parseVerb("add NVDA to nope", lists), null);
  assert.equal(parseVerb("add NVDA").list, null);
  assert.equal(parseVerb("holdings"), null);
  assert.equal(parseVerb(""), null);
});

test("recents keep the last 8, newest first, without duplicates", async () => {
  const { addRecent, recentFor, readRecents, writeRecents, RECENTS_MAX } = await import("../public/ui/verbs.js");
  let list = [];
  for (let i = 0; i < 12; i++) list = addRecent(list, { href: `#/research/T${i}`, label: `T${i}` });
  assert.equal(list.length, RECENTS_MAX);
  assert.equal(list[0].label, "T11");
  list = addRecent(list, { href: "#/research/T5", label: "T5" });
  assert.equal(list[0].label, "T5");
  assert.equal(list.filter((r) => r.label === "T5").length, 1);
  assert.equal(recentFor("#/research/aapl/valuation").label, "AAPL");
  assert.equal(recentFor("#/performance", "Performance").label, "Performance");
  assert.equal(recentFor("#/"), null);
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  writeRecents(storage, list);
  assert.deepEqual(readRecents(storage), list);
  store.set("pif.recents", "not json");
  assert.deepEqual(readRecents(storage), []);
});

test("row menu: trade item only for traders, research and pitch links are prefilled", async () => {
  const { rowMenuItems, SHORTCUTS } = await import("../public/interact.js");
  const base = rowMenuItems("BRK-B");
  assert.ok(!base.some((i) => i.id === "trade"));
  assert.equal(base.find((i) => i.id === "pitch").href, "#/pitches/new/BRK-B");
  assert.equal(rowMenuItems("AAPL", { trader: true }).find((i) => i.id === "trade").href, "#/transactions?symbol=AAPL");
  assert.ok(SHORTCUTS.some(([k]) => k === "?"));
});

test("GET /api/ticker-card/:symbol returns a light card for a signed-in member", async () => {
  const s = await startServer();
  try {
    const r = await s.api("/api/ticker-card/aapl", { auth: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.symbol, "AAPL");
    assert.ok(Array.isArray(r.body.watchlists));
    assert.ok("position" in r.body && "price" in r.body);
    const bad = await s.api("/api/ticker-card/!!", { auth: true });
    assert.equal(bad.status, 400);
  } finally { await s.stop(); }
});
