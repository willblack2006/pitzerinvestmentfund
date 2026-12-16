process.env.FINVIZ_MIN_INTERVAL_MS = process.env.FINVIZ_MIN_INTERVAL_MS || "5"; // tests: do not wait the real 5 s between Finviz calls
// E3 features on screen_history: saved-screen alerts (FD-9), weekly what-changed (FD-19), field-change alerts
// (FD-20), sentence builder (FD-36), Ask tool (FD-32), revision heatmap (FD-14), point-in-time backtest (FD-10).
require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert/strict");
const adb = require("../lib/db");
const { startServer } = require("./helpers");
const FA = require("../lib/fieldAlerts");
const SW = require("../lib/screenWatch");
const BT = require("../lib/screenBacktest");
const screen = require("../lib/data/screen");

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const snap = (symbol, extra = {}) => ({ symbol, name: symbol, price: 10, marketCap: 5e9, source: "finviz", as_of: new Date().toISOString(), license: "internal", ...extra });
const hist = (day, symbol, price, pe = null, cap = 5e9, vol = 1000, chg = 0) => adb.run("INSERT INTO screen_history (day, symbol, price, pe, market_cap, volume, change_pct) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (day, symbol) DO UPDATE SET price = excluded.price, pe = excluded.pe", [day, symbol, price, pe, cap, vol, chg]);
let setup;
const prep = async () => { setup ||= (async () => { await require("../lib/db/bootstrap").bootstrap(); })(); return setup; };
const member = async (name) => (await adb.one("INSERT INTO members (name, role, pinHash, passwordHash) VALUES (?, 'Analyst', '', 'x') RETURNING id", [name])).id;

test("FD-36 sentence parser reads common phrasings locally and refuses guesses", () => {
  const p = (s) => FA.parseText(s);
  assert.deepEqual([p("tell me when NVDA P/E falls below 30").rule.field, p("tell me when NVDA P/E falls below 30").rule.op, p("tell me when NVDA P/E falls below 30").rule.value], ["pe", "below", 30]);
  const price = p("alert me if AAPL price goes above $250").rule;
  assert.deepEqual([price.symbol, price.field, price.op, price.value], ["AAPL", "price", "above", 250]);
  const mv = p("let me know if TSLA moves more than 8% in a week").rule;
  assert.deepEqual([mv.op, mv.value, mv.windowDays, mv.field], ["move_pct", 8, 7, "price"]);
  assert.equal(p("MSFT market cap drops 10% over 30 days").rule.op, "fall_pct");
  assert.equal(p("MSFT market cap drops 10% over 30 days").rule.windowDays, 30);
  assert.equal(p("notify me when GME volume exceeds 50 million").rule.value, 50e6);
  const chg = p("BRK.B daily change below -3%").rule;
  assert.deepEqual([chg.symbol, chg.field, chg.value], ["BRK-B", "changePct", -3]);
  const none = p("hello there");
  assert.equal(none.rule, null);
  assert.ok(none.problems.length >= 2);
  assert.ok(p("tell me when NVDA P/E falls below 30").readAs.includes("NVDA P/E is at or below 30"));
});

test("cleanRule validates fields, ops and numbers", () => {
  assert.throws(() => FA.cleanRule({ symbol: "x y", field: "pe", op: "above", value: 1 }), /ticker/);
  assert.throws(() => FA.cleanRule({ symbol: "A", field: "roe", op: "above", value: 1 }), /field/);
  assert.throws(() => FA.cleanRule({ symbol: "A", field: "pe", op: "sideways", value: 1 }), /Choose/);
  assert.throws(() => FA.cleanRule({ symbol: "A", field: "price", op: "rise_pct", value: 0 }), /percent/);
  assert.throws(() => FA.cleanRule({ symbol: "A", field: "changePct", op: "rise_pct", value: 5 }), /already a percent/);
  assert.equal(FA.cleanRule({ symbol: "$brk.b", field: "price", op: "above", value: 5 }).symbol, "BRK-B");
});

test("conditionFor: thresholds, percent windows, stale and missing history", () => {
  const rows = [{ day: "2026-12-01", price: 100, pe: 20 }, { day: "2026-12-08", price: 112, pe: 25 }];
  const r = (op, value, windowDays = 7, field = "price") => FA.conditionFor({ field, op, value, windowDays }, rows, "2026-12-09");
  assert.equal(r("above", 110).state, 1);
  assert.equal(r("below", 110).state, 0);
  const c = r("rise_pct", 10);
  assert.equal(c.state, 1); near(c.changePct, 12);
  assert.equal(r("fall_pct", 10).state, 0);
  assert.equal(r("rise_pct", 10, 30).state, null, "no value 30 days earlier: not guessed");
  assert.equal(FA.conditionFor({ field: "price", op: "above", value: 1, windowDays: 7 }, rows, "2026-12-30").state, null, "stale data is not now");
  assert.equal(FA.conditionFor({ field: "volume", op: "above", value: 1, windowDays: 7 }, [{ day: "2026-12-08", volume: null }], "2026-12-09").state, null);
});

test("FD-9: first check records a baseline; later entries and exits alert only the members watching", async () => {
  await prep();
  const al = await member("Al"), bo = await member("Bo");
  await adb.run("DELETE FROM notifications");
  await screen.saveSnapshot([snap("AAA", { pe: 10 }), snap("BBB", { pe: 30 }), snap("CCC", { pe: 12 })]);
  const v = (await adb.one("INSERT INTO screen_views (owner_id, name, filters) VALUES (?, 'Cheap', ?) RETURNING id", [al, JSON.stringify({ f: ["pe:max:20"] })])).id;
  await adb.run("INSERT INTO screen_watch (view_id, member_id) VALUES (?, ?)", [v, al]);
  const first = await SW.evaluateViews();
  assert.equal(first.baselined, 1); assert.deepEqual(first.events, []);
  assert.equal((await adb.one("SELECT COUNT(*) AS n FROM screen_view_members WHERE view_id = ?", [v])).n, 2);
  // BBB gets cheap, CCC gets expensive.
  await screen.saveSnapshot([snap("AAA", { pe: 10 }), snap("BBB", { pe: 15 }), snap("CCC", { pe: 40 })]);
  const second = await SW.evaluateViews();
  assert.deepEqual(second.events.map((e) => [e.name, e.entered, e.exited]), [["Cheap", ["BBB"], ["CCC"]]]);
  assert.equal(await SW.notifyWatchers(second.events), 1);
  assert.equal((await adb.many("SELECT * FROM notifications WHERE memberId = ? AND type = 'screenAlert'", [al])).length, 1);
  assert.equal((await adb.many("SELECT * FROM notifications WHERE memberId = ?", [bo])).length, 0, "not watching, not told");
  assert.deepEqual((await SW.evaluateViews()).events, [], "nothing new, nothing repeated");
  // Weekly view lists the events and the tracked-since date.
  await hist(new Date().toISOString().slice(0, 10), "AAA", 10, 10);
  const w = await SW.weeklyChanges({ memberId: al });
  const cheap = w.screens.find((s) => s.name === "Cheap");
  assert.deepEqual([cheap.entered.map((e) => e.symbol), cheap.exited.map((e) => e.symbol), cheap.watching], [["BBB"], ["CCC"], true]);
  assert.ok(cheap.trackedSince);
});

test("FD-20: rules fire when the condition becomes true, once, and re-arm; the first check only records", async () => {
  await prep();
  const m = await member("Cy"); await adb.run("DELETE FROM notifications WHERE memberId = ?", [m]);
  const today = "2026-12-09";
  await adb.run("DELETE FROM screen_history WHERE symbol = 'FFF'");
  await hist("2026-12-01", "FFF", 100, 20); await hist("2026-12-08", "FFF", 100, 20);
  const above = await FA.createRule(m, { symbol: "FFF", field: "price", op: "above", value: 105 });
  const moved = await FA.createRule(m, { symbol: "FFF", field: "pe", op: "rise_pct", value: 10, windowDays: 7 });
  assert.equal((await FA.evaluate({ today })).fired, 0);   // baseline
  await hist("2026-12-09", "FFF", 110, 25);
  const r = await FA.evaluate({ today });
  assert.equal(r.fired, 2);
  const inbox = await adb.many("SELECT type, title, body FROM notifications WHERE memberId = ? AND type = 'fieldAlert'", [m]);
  assert.equal(inbox.length, 1); assert.match(inbox[0].body, /FFF price is at or above \$105/); assert.match(inbox[0].body, /FFF P\/E rises by 10% or more/);
  assert.equal((await FA.evaluate({ today })).fired, 0, "still true: no repeat");
  await hist("2026-12-09", "FFF", 100, 20);
  assert.equal((await FA.evaluate({ today })).fired, 0);   // back below: re-armed
  await hist("2026-12-09", "FFF", 120, 20);
  assert.equal((await FA.evaluate({ today })).fired, 1);
  assert.equal((await FA.listRules(m)).length, 2);
  await FA.deleteRule(m, above.id); await FA.deleteRule(m, moved.id);
});

test("FD-14 heatmap: implied EPS and P/E changes, null (not zero) without history", async () => {
  await prep();
  await adb.run("DELETE FROM positions"); await adb.run("DELETE FROM screen_history WHERE symbol IN ('HHH', 'III')");
  await adb.run("INSERT INTO positions (symbol, shares, lastPrice, avgCost, totalCost, marketValue) VALUES ('HHH', 1, 10, 10, 10, 10), ('III', 1, 10, 10, 10, 10)");
  const last = "2026-12-08";
  await hist(addDays(last, -35), "HHH", 100, 20);   // EPS 5
  await hist(last, "HHH", 110, 20);                 // EPS 5.5
  await hist(last, "III", 50, 10);
  const h = await SW.revisionHeatmap({ scope: "holdings" });
  const hh = h.rows.find((r) => r.symbol === "HHH"), ii = h.rows.find((r) => r.symbol === "III");
  near(hh.eps[30].pct, 10); assert.equal(hh.eps[7], null); assert.equal(hh.pe[30].pct, 0);
  assert.equal(ii.eps[30], null);
  assert.match(h.method, /not analyst|not analyst estimate/i);
  assert.ok(h.available.includes("P/E"));
});

test("FD-10 backtest: forward returns vs all stocks and benchmark, with survivorship counted", async () => {
  await prep();
  await adb.run("DELETE FROM screen_history");
  await screen.saveSnapshot(Array.from({ length: 520 }, (_, i) => snap(`T${i}`, { marketCap: i < 260 ? 1e9 : 1e8 })));
  const base = "2026-06-01";
  const days = Array.from({ length: 11 }, (_, k) => addDays(base, k));
  await adb.tx(async (t) => {
    for (let k = 0; k < days.length; k++) for (let i = 0; i < 520; i++) {
      if (k === 10 && i === 0) continue;   // T0 left the pull before the last exit day
      await t.run("INSERT INTO screen_history (day, symbol, price, market_cap, pe) VALUES (?, ?, ?, ?, ?)", [days[k], `T${i}`, i < 260 ? 10 * 1.02 ** k : 10, i < 260 ? 1e9 : 1e8, 15]);
    }
  });
  const bars = days.map((d, k) => ({ date: d, close: 100 * 1.001 ** k }));
  const filtersJson = JSON.stringify({ f: ["marketCap:min:500000000", "roe:min:15"] });
  const r = await BT.run({ filtersJson, horizon: 5, bench: async () => bars });
  assert.equal(r.state, "ok");
  assert.deepEqual(r.ignored, ["roe:min:15"]);
  assert.equal(r.periods.length, 2);
  near(r.periods[0].avgReturn, 1.02 ** 5 - 1); near(r.periods[0].universeReturn, (1.02 ** 5 - 1) / 2);
  near(r.periods[0].benchReturn, 1.001 ** 5 - 1);
  assert.equal(r.periods[1].missingExit, 1); assert.equal(r.summary.missingExit, 1);
  assert.ok(r.caveats.some((c) => /Survivorship/.test(c)) && r.caveats.some((c) => /short/.test(c)));
  assert.ok(r.summary.avgExcessVsBench > 0);
  // Honest states
  assert.equal((await BT.run({ filtersJson: JSON.stringify({ f: ["roe:min:15"] }), bench: async () => bars })).state, "not_testable");
  assert.equal((await BT.run({ filtersJson, horizon: 63, bench: async () => bars })).state, "insufficient_history");
  assert.equal((await BT.run({ filtersJson: "{}" })).state, "no_filters");
  const nob = await BT.run({ filtersJson, horizon: 5, bench: async () => { throw new Error("offline"); } });
  assert.match(nob.benchNote, /unavailable/); assert.equal(nob.periods[0].benchReturn, null);
});

test("FD-32: Ask PIF tool exposes screen changes read-only", async () => {
  await prep();
  const { TOOLS } = require("../lib/agents/tools");
  assert.ok(TOOLS.get_screen_changes);
  const out = await TOOLS.get_screen_changes.run({ days: 30, symbol: "" });
  assert.ok(Array.isArray(out.data.screens)); assert.ok(out.data.coverage);
  assert.equal(out.source_url, "#/screen-watch");
  await assert.rejects(() => TOOLS.get_screen_changes.run({ days: 7, symbol: "bad symbol!" }));
});

test("routes: sign-in required, rules are per member, sentence parse saves nothing", async () => {
  const s = await startServer({ shareDb: true });
  try {
    for (const p of ["/api/data/field-alerts", "/api/data/screen-watch/changes", "/api/data/screen-watch/heatmap", "/api/data/screen-watch/backtest?view=1"])
      assert.equal((await s.api(p)).status, 401, p);
    assert.equal((await s.api("/api/data/field-alerts/parse", { method: "POST", body: { text: "x" } })).status, 401);
    const a = await s.createMember("Ann"), b = await s.createMember("Ben");
    const parsed = await s.api("/api/data/field-alerts/parse", { method: "POST", member: a.cookie, body: { text: "tell me when NVDA P/E falls below 30" } });
    assert.equal(parsed.body.rule.field, "pe"); assert.equal(parsed.body.usedAi, false);
    assert.equal((await s.api("/api/data/field-alerts", { member: a.cookie })).body.rules.length, 0, "parsing alone saves nothing");
    const made = await s.api("/api/data/field-alerts", { method: "POST", member: a.cookie, body: parsed.body.rule });
    assert.equal(made.status, 201);
    assert.ok(made.body.warning, "no stored history for the ticker is said out loud");
    assert.equal((await s.api("/api/data/field-alerts", { method: "POST", member: a.cookie, body: { symbol: "AAPL", field: "pe", op: "above", value: -1 } })).status, 400);
    assert.equal((await s.api("/api/data/field-alerts", { member: b.cookie })).body.rules.length, 0);
    assert.equal((await s.api(`/api/data/field-alerts/${made.body.id}`, { method: "DELETE", member: b.cookie })).status, 404);
    assert.equal((await s.api(`/api/data/field-alerts/${made.body.id}`, { method: "PATCH", member: b.cookie, body: { active: false } })).status, 404);
    assert.equal((await s.api("/api/data/field-alerts", { member: a.cookie })).body.rules.length, 1);
    assert.equal((await s.api(`/api/data/field-alerts/${made.body.id}`, { method: "DELETE", member: a.cookie })).status, 200);
    // watch flag is per member and survives deleting the screen cleanly
    const v = await s.api("/api/data/screen-views", { method: "POST", member: a.cookie, body: { name: "Mine", filters: { f: ["pe:max:20"] } } });
    assert.equal((await s.api(`/api/data/screen-watch/${v.body.id}`, { method: "PUT", member: b.cookie, body: { enabled: true } })).status, 200);
    const ch = await s.api("/api/data/screen-watch/changes", { member: b.cookie });
    assert.equal(ch.body.screens.find((x) => x.id === v.body.id).watching, true);
    assert.equal((await s.api("/api/data/screen-watch/changes", { member: a.cookie })).body.screens.find((x) => x.id === v.body.id).watching, false);
    assert.equal((await s.api("/api/data/screen-watch/99999", { method: "PUT", member: a.cookie, body: { enabled: true } })).status, 404);
    const bt = await s.api(`/api/data/screen-watch/backtest?view=${v.body.id}`, { member: a.cookie });
    assert.equal(bt.status, 200); assert.ok(["insufficient_history", "ok"].includes(bt.body.state)); assert.ok(bt.body.caveats.length >= 3);
    assert.equal((await s.api(`/api/data/screen-views/${v.body.id}`, { method: "DELETE", member: a.cookie })).status, 200);
    assert.equal((await s.dbOne("SELECT COUNT(*) AS n FROM screen_watch WHERE view_id = ?", [v.body.id])).n, 0);
  } finally { await s.stop(); }
});
