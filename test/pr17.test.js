// PR-17: filter-chip text, role presets, ics token route, and the new endpoints.
const test = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("./helpers");

test("filter chips parse and read in plain language", async () => {
  const c = await import("../public/ui/filterChips.js");
  assert.deepEqual(c.parseChip("pe<20"), { field: "pe", op: "<", value: 20 });
  assert.deepEqual(c.parseChip("mcap>10B"), { field: "mcap", op: ">", value: 1e10 });
  assert.deepEqual(c.parseChip("peer: nvda"), { field: "peer", value: "NVDA" });
  assert.ok(c.parseChip("zzz>1").error);
  assert.ok(c.parseChip("pe<abc").error);
  const chips = [c.parseChip("peer:NVDA"), c.parseChip("pe<20"), c.parseChip("growth>0")];
  assert.equal(c.describeChips(chips, { shown: 3, total: 40 }), "Showing companies that are a competitor of NVDA, with P/E under 20 and revenue growth over 0% (3 of 40).".replace("with P/E", "with P/E"));
  assert.equal(c.describeChips([c.parseChip("mcap>10B")]), "Showing companies with market cap over $10 billion.");
  assert.equal(c.describeChips([]), "Showing every candidate.");
  const rows = [{ sourcedFrom: ["NVDA"], peTTM: 15, revenueGrowthTTM: 5, marketCap: 20000 }, { sourcedFrom: ["AMD"], peTTM: 30, revenueGrowthTTM: null, marketCap: 5 }];
  assert.equal(rows.filter((r) => c.matchesChips(r, chips)).length, 1);
  assert.equal(rows.filter((r) => c.matchesChips(r, [c.parseChip("mcap>10B")])).length, 1); // marketCap is in millions
});

test("role presets map to the member flags and back", async () => {
  const r = await import("../public/ui/rolePresets.js");
  assert.deepEqual(r.presetFlags("trader"), { isAdmin: false, canTrade: true, canUseAi: true });
  assert.equal(r.presetFlags("nope"), null);
  for (const k of Object.keys(r.ROLE_PRESETS)) assert.equal(r.presetFor(r.presetFlags(k)), k);
  assert.equal(r.presetFor({ isAdmin: false, canTrade: true, canUseAi: false }), null);
  assert.equal(r.presetFor({ isAdmin: true, canTrade: false, canUseAi: false }), "admin");
  const { people, bad } = r.parseInviteList("Ana Lee <ana@x.com>, bob@y.com; bob@y.com\nnot-an-email");
  assert.deepEqual(people, [{ name: "Ana Lee", email: "ana@x.com" }, { name: "Bob", email: "bob@y.com" }]);
  assert.deepEqual(bad, ["not-an-email"]);
});

test("ics token route: member creates, token feed is public and read-only, bad or revoked tokens 404", async () => {
  const s = await startServer({ shareDb: true });
  try {
    const cookie = await s.ensureAdmin();
    assert.equal((await s.api("/api/calendar/ics-token", { method: "POST" })).status, 401);
    const made = await s.api("/api/calendar/ics-token", { method: "POST", member: cookie });
    assert.equal(made.status, 200);
    assert.match(made.body.path, /^\/api\/calendar\/feed\/[A-Za-z0-9_-]{43}\.ics$/);
    assert.equal((await s.api("/api/calendar/ics-token", { member: cookie })).body.active, true);
    const res = await fetch(s.base + made.body.path); // no cookie
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/calendar/);
    assert.match(await res.text(), /BEGIN:VCALENDAR/);
    assert.equal((await fetch(s.base + made.body.path, { method: "POST" })).status === 200, false);
    assert.equal((await fetch(s.base + "/api/calendar/feed/" + "b".repeat(43) + ".ics")).status, 404);
    assert.equal((await fetch(s.base + "/api/calendar/feed/short.ics")).status, 401); // not allowlisted, so it is the signed-in wall
    await s.api("/api/calendar/ics-token", { method: "DELETE", member: cookie });
    assert.equal((await fetch(s.base + made.body.path)).status, 404);
  } finally { await s.stop(); }
});

test("settings activity links and calendar filters", async () => {
  const { activityLink } = await import("../public/views/settings.js");
  assert.equal(activityLink({ action: "member.add", detail: { id: 4 } }), "#/members/4");
  assert.equal(activityLink({ action: "transaction.buy", detail: { symbol: "AAPL" } }), "#/research/AAPL");
  assert.equal(activityLink({ action: "settings.update", detail: {} }), "#/settings");
  const { filterEvents } = await import("../public/views/calendar.js");
  const ev = [{ date: "2026-12-10", type: "earnings", title: "AAPL earnings" }, { date: "2026-12-30", type: "earnings", title: "MSFT earnings" }, { date: "2026-12-11", type: "macro", title: "CPI release" }];
  const ctx = { owned: ["AAPL"], watched: ["MSFT"], mine: [] };
  assert.equal(filterEvents(ev, { scope: "holdings", symbol: "", week: "", ...ctx }, "2026-12-09").length, 1);
  assert.equal(filterEvents(ev, { scope: "macro", symbol: "", week: "", ...ctx }, "2026-12-09")[0].title, "CPI release");
  assert.equal(filterEvents(ev, { scope: "all", symbol: "", week: "1", ...ctx }, "2026-12-09").length, 2);
  assert.equal(filterEvents(ev, { scope: "all", symbol: "MSFT", week: "", ...ctx }, "2026-12-09").length, 1);
  const { swipeAction } = await import("../public/ui/swipeRows.js").catch(() => ({}));
  if (swipeAction) { assert.equal(swipeAction(-100, 5), "alert"); assert.equal(swipeAction(100, 5), "list"); assert.equal(swipeAction(100, 90), null); }
});

test("pitch list marks my votes, prefill endpoint, prefs for list order and feed views", async () => {
  const s = await startServer({ shareDb: true });
  try {
    const cookie = await s.ensureAdmin();
    assert.equal((await s.api("/api/pitches/prefill/AAPL")).status, 401);
    const pre = await s.api("/api/pitches/prefill/AAPL", { member: cookie });
    assert.equal(pre.status, 200);
    assert.equal(pre.body.symbol, "AAPL");
    assert.equal((await s.api("/api/pitches/prefill/bad!", { member: cookie })).status, 400);
    const made = await s.api("/api/pitches", { method: "POST", member: cookie, body: { symbol: "AAPL", direction: "buy", title: "t" } });
    assert.ok([200, 201].includes(made.status), JSON.stringify(made.body));
    const list = await s.api("/api/pitches", { member: cookie });
    assert.equal(list.body[0].iVoted, false);
    const put = await s.api("/api/prefs", { method: "PUT", member: cookie, body: { listOrder: { fund: ["msft", "aapl", "no good"] }, feedViews: [{ name: "AAPL", filter: "all", symbol: "AAPL", member: "" }], feedDone: [3, 3, "x"], density: "compact" } });
    assert.equal(put.status, 200);
    assert.deepEqual(put.body.listOrder.fund, ["MSFT", "AAPL"]);
    assert.deepEqual(put.body.feedDone, [3]);
    assert.equal(put.body.feedViews[0].name, "AAPL");
    assert.equal((await s.api("/api/prefs", { method: "PUT", member: cookie, body: { density: "huge" } })).status, 400);
    // Mark-all-read undo restores the watermark exactly.
    const r1 = await s.api("/api/feed/read", { method: "POST", member: cookie, body: { lastReadId: 5 } });
    const r2 = await s.api("/api/feed/read", { method: "POST", member: cookie, body: { lastReadId: 2, reset: true } });
    assert.equal(r1.body.lastReadId, 5);
    assert.equal(r2.body.lastReadId, 2);
  } finally { await s.stop(); }
});
