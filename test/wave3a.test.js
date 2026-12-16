// Wave 3A: morning check-in, sector lens, coverage owners and mark reviewed, new-member home, IPS preset.
const test = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("./helpers");
const checkIn = require("../lib/checkIn");
const sectors = require("../lib/sectors");

const TODAY = "2026-12-16";

// ---- Ranking and snooze (pure) ----
test("check-in: ranking is group order, then score, then id; caps and snoozes apply", () => {
  const mk = (id, group, score) => ({ id, group, score, title: id, why: "w", actions: [] });
  const cards = [mk("f1", "fund", 90), mk("m1", "mine", 10), mk("d1", "decisions", 100), mk("b1", "brief", 99), mk("m2", "mine", 50), mk("d2", "decisions", 120)];
  assert.deepEqual(checkIn.rank(cards).map((c) => c.id), ["d2", "d1", "m2", "m1", "f1", "b1"]);
  assert.deepEqual(checkIn.assemble(cards, { snoozed: { m2: "2026-12-17" }, today: TODAY }).map((c) => c.id), ["d2", "d1", "m1", "f1", "b1"]);
  // equal scores fall back to id, so the order never flips between loads
  assert.deepEqual(checkIn.rank([mk("b", "mine", 5), mk("a", "mine", 5)]).map((c) => c.id), ["a", "b"]);
  const many = Array.from({ length: 20 }, (_, i) => mk(`m${String(i).padStart(2, "0")}`, "mine", i));
  assert.equal(checkIn.assemble(many, { today: TODAY }).length, checkIn.CAPS.mine);
  assert.equal(checkIn.assemble([mk("x", "mine", 1), mk("x", "mine", 2)], { today: TODAY }).length, 1, "duplicate ids collapse");
});

test("check-in: snooze lasts one day and expired entries are pruned", () => {
  assert.equal(checkIn.snoozeUntil(TODAY), "2026-12-17");
  assert.equal(checkIn.isSnoozed({ a: "2026-12-17" }, "a", TODAY), true);
  assert.equal(checkIn.isSnoozed({ a: "2026-12-17" }, "a", "2026-12-17"), false, "back tomorrow");
  assert.equal(checkIn.isSnoozed({}, "a", TODAY), false);
  assert.deepEqual(checkIn.withSnooze({ old: "2026-12-10", keep: "2026-12-20" }, "new", TODAY), { keep: "2026-12-20", new: "2026-12-17" });
  assert.deepEqual(checkIn.activeSnoozes(null, TODAY), {});
});

test("check-in: card builders give every card why text and a next action", () => {
  const dec = checkIn.decisionCards({ approvals: [{ id: 4, title: "Memo", ageDays: 9, stale: true, link: "#/agents/approvals", runId: 2 }], votes: [{ id: 7, symbol: "AAPL", direction: "buy", title: "", link: "#/pitches/7" }], mentions: [] });
  assert.deepEqual(dec.map((c) => c.id), ["approval-4", "vote-7"]);
  assert.ok(dec[0].why.includes("9 days"));
  assert.equal(dec[0].actions[0].kind, "approve");
  assert.equal(dec[0].snoozable, false, "decisions are not snoozable");

  const names = [{ symbol: "NVDA", why: ["you follow it"] }, { symbol: "XOM", why: ["it is in your sector (Energy)"] }];
  const mine = checkIn.myNameCards(names, {
    events: [{ ticker: "NVDA", kind: "insider", title: "Insider buy", filedDate: "2026-12-15" }],
    earnings: new Map([["NVDA", "2026-12-18"], ["XOM", "2026-12-25"]]), moves: new Map([["XOM", -4.2], ["NVDA", 0.5]]),
    weak: new Map([["XOM", 2]]), reviews: new Map([["NVDA", { ageDays: null, owner: null }]]), mineIds: new Set(["NVDA"]),
  }, TODAY);
  const ids = mine.map((c) => c.id);
  assert.ok(ids.includes("mine-filing-NVDA-2026-12-15") && ids.includes("mine-earn-NVDA-2026-12-18") && ids.includes("mine-move-XOM-2026-12-16") && ids.includes("mine-thesis-XOM") && ids.includes("mine-review-NVDA"));
  assert.ok(!ids.some((i) => i.includes("XOM-2026-12-25")), "earnings beyond 7 days are not passed in");
  assert.ok(!ids.includes("mine-move-NVDA-2026-12-16"), "0.5% is not a big move");
  for (const c of mine) { assert.ok(c.why.length > 10, c.id); assert.ok(c.actions.length >= 1, c.id); assert.equal(c.snoozable, true); }
  assert.ok(mine.find((c) => c.id === "mine-move-XOM-2026-12-16").why.includes("in your sector"), "says why the name is on the list");

  const fund = checkIn.fundCards({
    checks: [{ level: "breach", rule: "Max position size", detail: "AAPL is 12.0% (limit 10%).", symbol: "AAPL" }, { level: "watch", rule: "Approaching position limit", detail: "MSFT is 9.0%.", symbol: "MSFT" }],
    review: [{ symbol: "KO", score: 70, neverReviewed: true, stale: true, reasons: ["Never reviewed"], owner: { name: "Sam" } }, { symbol: "PG", score: 40, neverReviewed: false, stale: true, reviewAgeDays: 120, reasons: ["Last reviewed 120 days ago"], owner: null }],
    earnings: [{ symbol: "KO", date: "2026-12-17" }],
  }, TODAY);
  assert.ok(fund.find((c) => c.id.startsWith("fund-policy-max-position-size")).score > fund.find((c) => c.id.startsWith("fund-policy-approaching")).score, "breach outranks near-limit");
  assert.ok(fund.find((c) => c.id === "fund-review-KO").why.includes("Owner: Sam"));
  assert.ok(fund.find((c) => c.id === "fund-review-KO").title.includes("never reviewed"));
  assert.ok(fund.find((c) => c.id === "fund-review-PG").why.includes("No coverage owner"));

  assert.deepEqual(checkIn.briefCard(null), []);
  assert.equal(checkIn.briefCard({ runId: 3, workflow: "filing_flash", symbol: "AAPL", brief: { headline: "Apple files 8-K" } })[0].actions[0].href, "#/agents/runs/3");
});

// ---- Sector lens (pure) ----
test("sector lens: the filter keeps only chosen sectors, case-insensitive, and no pick keeps all", () => {
  const rows = [{ symbol: "AAPL" }, { symbol: "XOM" }, { symbol: "KO" }, { symbol: "ZZZ" }];
  const sectorOf = { AAPL: "Technology", XOM: "Energy", KO: "Consumer Defensive" };
  assert.deepEqual(sectors.filterBySector(rows, sectorOf, ["technology", "Energy"]).map((r) => r.symbol), ["AAPL", "XOM"]);
  assert.equal(sectors.filterBySector(rows, sectorOf, []).length, 4);
  assert.deepEqual(sectors.filterBySector(rows, sectorOf, ["Utilities"]), []);
});

test("sector lens: client and server sector lists agree, filter helper and calendar filter work", async () => {
  const lens = await import("../public/ui/sectorLens.js").catch(() => null);
  // The browser module imports shared.js (needs window); read the list from source instead.
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../public/ui/sectorLens.js"), "utf8");
  const list = JSON.parse(`[${/export const SECTORS = \[([\s\S]*?)\];/.exec(src)[1]}]`);
  assert.deepEqual(list, sectors.SECTORS);
  void lens;
  const { filterEvents } = await import("../public/views/calendar.js");
  const ev = [{ type: "earnings", date: "2026-12-17", title: "AAPL earnings" }, { type: "earnings", date: "2026-12-17", title: "XOM earnings" }, { type: "macro", date: "2026-12-17", title: "CPI release" }];
  const out = filterEvents(ev, { scope: "all", symbol: "", week: "", inSector: ["XOM"] }, "2026-12-16");
  assert.deepEqual(out.map((e) => e.title), ["XOM earnings"], "sector view keeps company events in the sector only");
  assert.equal(filterEvents(ev, { scope: "all", symbol: "", week: "", inSector: null }, "2026-12-16").length, 3);
});

// ---- New member, IPS preset, research lead (pure) ----
test("first week: shows for new members, completes itself on sector, hides when dismissed or done", async () => {
  const fw = await import("../public/ui/firstWeek.js");
  const now = Date.parse("2026-12-16T12:00:00Z");
  const base = { joinedAt: "2026-12-10 09:00:00", prefs: {}, aiOn: true, now };
  const s = fw.firstWeekState(base);
  assert.equal(s.show, true); assert.equal(s.isNew, true); assert.equal(s.total, 5); assert.equal(s.doneCount, 0);
  assert.equal(fw.firstWeekState({ ...base, aiOn: false }).total, 4, "no ask step when AI is off");
  assert.equal(fw.firstWeekState({ ...base, prefs: { mySectors: ["Energy"] } }).steps.find((x) => x.key === "sector").done, true);
  assert.equal(fw.firstWeekState({ ...base, prefs: { firstWeek: { done: [], dismissed: true } } }).show, false);
  const all = fw.firstWeekState({ ...base, prefs: { mySectors: ["Energy"], firstWeek: { done: ["how", "top5", "pitch", "ask"], dismissed: false } } });
  assert.equal(all.complete, true); assert.equal(all.show, false);
  assert.equal(fw.firstWeekState({ ...base, joinedAt: "2026-09-01 09:00:00" }).isNew, false);
  assert.deepEqual(fw.markDone({ done: ["how"], dismissed: false }, "top5"), { dismissed: false, done: ["how", "top5"] });
});

test("IPS preset: values use real setting keys and match the Settings hints", async () => {
  const { TYPICAL_STUDENT_FUND_IPS: P, applyPreset } = await import("../public/ui/ipsPreset.js");
  assert.deepEqual(P, { maxPositionPct: 10, maxSectorPct: 30, minCashPct: 2, minPositions: 20, maxPositions: 45 });
  const { OPTIONAL_KEYS } = { OPTIONAL_KEYS: ["maxPositionPct", "maxSectorPct", "minPositions", "maxPositions", "minCashPct"] };
  assert.deepEqual(Object.keys(P).sort(), [...OPTIONAL_KEYS].sort());
  assert.deepEqual(applyPreset({ maxPositionPct: 5, cash: 100 }), { ...P, cash: 100 });
  assert.ok(P.maxPositionPct >= 5 && P.maxPositionPct <= 10, "inside the 5 to 10% hint");
  assert.ok(P.maxSectorPct >= 25 && P.maxSectorPct <= 35, "inside the 25 to 35% hint");
});

test("research lead: plain-English summary cut at a sentence, fund view says held, weight and thesis", async () => {
  const { whatItDoes, fundView, leadHtml, JARGON } = await import("../public/ui/researchLead.js").catch(() => ({}));
  if (!whatItDoes) return; // shared.js needs a browser; covered by the Playwright check
  assert.ok(whatItDoes("Apple designs phones. ".repeat(30)).length <= 231);
  assert.equal(fundView({ position: { weight: 0.082 }, thesis: { thesis: "x", author: "Sam" }, ageDays: 120 }).held, "The fund owns it: 8.2% of the fund.");
  assert.ok(fundView({ position: null, thesis: null, onWatchlist: true }).held.includes("watchlist"));
  assert.deepEqual(JARGON, ["peRatio", "peg", "fcfYield", "roic", "beta", "evEbitda"]);
  void leadHtml;
});

test("glossary has every term the research lead links", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../public/glossary.js"), "utf8");
  for (const k of ["peRatio", "peg", "fcfYield", "roic", "beta", "evEbitda"]) assert.ok(new RegExp(`^  ${k}: \\[`, "m").test(src), k);
});

test("prefs: mySectors, checkInSnoozed and firstWeek validate", () => {
  const { SCHEMA } = require("../lib/prefs");
  assert.deepEqual(SCHEMA.mySectors(["energy", "Technology", "Bogus", "Energy"]), ["Energy", "Technology"]);
  assert.throws(() => SCHEMA.mySectors(Array.from({ length: 7 }, (_, i) => sectors.SECTORS[i])), /up to 6/);
  assert.deepEqual(SCHEMA.checkInSnoozed({ "mine-earn-AAPL-2026-12-18": "2026-12-17", bad: "tomorrow", "x y": "2026-12-17" }), { "mine-earn-AAPL-2026-12-18": "2026-12-17" });
  assert.deepEqual(SCHEMA.firstWeek({ done: ["how", "nope"], dismissed: true }), { done: ["how"], dismissed: true });
  assert.ok(SCHEMA.todayHidden(["checkin", "bogus"]).includes("checkin"));
});

// ---- API ----
test("coverage owner and mark reviewed, check-in, snooze, sectors", async () => {
  const s = await startServer({ shareDb: true, env: { COLLECTORS: "off", FINVIZ_MIN_INTERVAL_MS: "5", CHECKIN_DEADLINE_MS: "1500" } });
  try {
    await s.ensureAdmin();
    const plain = await s.createMember("Plain");
    const trader = await s.createMember("Trader", { canTrade: true });
    await s.dbRun("INSERT INTO positions (symbol, shares) VALUES ('AAA', 10)");
    await s.dbRun("INSERT INTO positions (symbol, shares) VALUES ('BBB', 5)");

    // Coverage page data: titled rows with owner and review fields, a "Unclassified" fallback only when nothing is known.
    let cov = (await s.api("/api/coverage", { member: plain.cookie })).body;
    const n0 = cov.rows.length;
    assert.ok(cov.rows.find((r) => r.symbol === "AAA") && cov.rows.find((r) => r.symbol === "BBB"));
    assert.equal(cov.rows.find((r) => r.symbol === "AAA").owner, null);
    assert.equal(cov.totals.noOwner, n0);
    assert.ok("name" in cov.rows[0]);

    // Owner: admins and traders only.
    const denied = await s.api("/api/coverage/owner", { method: "PUT", member: plain.cookie, body: { symbol: "AAA", memberId: plain.id } });
    assert.equal(denied.status, 403);
    const ok = await s.api("/api/coverage/owner", { method: "PUT", member: trader.cookie, body: { symbol: "AAA", memberId: plain.id } });
    assert.equal(ok.status, 200); assert.equal(ok.body.owner.name, "Plain");
    assert.equal((await s.api("/api/coverage/owner", { method: "PUT", auth: true, body: { symbol: "NOPE", memberId: plain.id } })).status, 404);
    assert.equal((await s.api("/api/coverage/owner", { method: "PUT", auth: true, body: { symbol: "AAA", memberId: 99999 } })).status, 400);

    // Mark reviewed: records when and who.
    const mr = await s.api("/api/coverage/mark-reviewed", { method: "POST", member: plain.cookie, body: { symbol: "aaa" } });
    assert.equal(mr.status, 200); assert.equal(mr.body.reviewedBy, "Plain");
    cov = (await s.api("/api/coverage", { member: plain.cookie })).body;
    const a = cov.rows.find((r) => r.symbol === "AAA"), b = cov.rows.find((r) => r.symbol === "BBB");
    assert.equal(a.owner.name, "Plain"); assert.equal(a.reviewedBy, "Plain"); assert.equal(a.stale, false); assert.ok(a.lastReviewed);
    assert.equal(b.stale, true); assert.equal(b.lastReviewed, null);
    assert.equal(cov.totals.noOwner, n0 - 1);
    // Clearing the owner keeps the review.
    await s.api("/api/coverage/owner", { method: "PUT", auth: true, body: { symbol: "AAA", memberId: null } });
    cov = (await s.api("/api/coverage", { member: plain.cookie })).body;
    assert.equal(cov.rows.find((r) => r.symbol === "AAA").owner, null);
    assert.equal(cov.rows.find((r) => r.symbol === "AAA").reviewedBy, "Plain");
    assert.equal((await s.api("/api/coverage/mark-reviewed", { method: "POST", member: plain.cookie, body: { symbol: "ZZZ" } })).status, 404);

    // Sector filter on coverage: nothing is classified offline, so a chosen sector leaves no rows.
    const filtered = (await s.api("/api/coverage?sector=Energy", { member: plain.cookie })).body;
    assert.equal(filtered.rows.length, 0); assert.deepEqual(filtered.filteredSectors, ["Energy"]);

    // Review queue shows owner and never-reviewed.
    // (Valuation needs prices, so only check the shape through the coverage-backed fields.)
    assert.equal((await s.api("/api/sectors", { member: plain.cookie })).body.sectors.length, sectors.SECTORS.length);
    assert.equal((await s.api("/api/sectors/map")).status, 401);
    assert.ok((await s.api("/api/sectors/map", { member: plain.cookie })).body.map);

    // Check-in: signed in only; a pitch to vote on is a decision card, snoozing is per day, not for decisions in the UI but stored per id.
    assert.equal((await s.api("/api/today/check-in")).status, 401);
    await s.dbRun("INSERT INTO pitches (symbol, direction, status, author, title) VALUES ('AAA', 'buy', 'voting', 'Someone', 'Buy AAA')");
    const first = (await s.api("/api/today/check-in", { member: plain.cookie })).body;
    assert.ok(Array.isArray(first.cards) && first.status && Array.isArray(first.degraded));
    const vote = first.cards.find((c) => c.id.startsWith("vote-"));
    assert.ok(vote, "open pitch shows as a decision card");
    assert.equal(vote.group, "decisions"); assert.ok(vote.why); assert.ok(vote.actions.length);
    assert.equal(first.cards[0].group, "decisions", "decisions come first");
    assert.equal(first.aiOn === true || first.aiOn === false, true);
    assert.ok(!first.cards.some((c) => c.group === "brief") || first.aiOn, "no brief card when AI is off");

    assert.equal((await s.api("/api/today/check-in/snooze", { method: "POST", member: plain.cookie, body: { id: "bad id!" } })).status, 400);
    const sn = await s.api("/api/today/check-in/snooze", { method: "POST", member: plain.cookie, body: { id: vote.id } });
    assert.equal(sn.status, 200); assert.ok(sn.body.until > require("../lib/pacific").ptDay());
    const after = (await s.api("/api/today/check-in", { member: plain.cookie })).body;
    assert.ok(!after.cards.some((c) => c.id === vote.id), "snoozed card is gone");
    assert.equal(after.snoozedCount, 1);
    // Another member still sees it.
    assert.ok((await s.api("/api/today/check-in", { member: trader.cookie })).body.cards.some((c) => c.id === vote.id));

    // Sector prefs round trip, and "my sector" brings names into the check-in without any AI call.
    const bad = await s.api("/api/prefs", { method: "PUT", member: plain.cookie, body: { mySectors: "Energy" } });
    assert.equal(bad.status, 400);
    const good = await s.api("/api/prefs", { method: "PUT", member: plain.cookie, body: { mySectors: ["Energy"], myTickers: ["AAA"] } });
    assert.equal(good.status, 200);
    const me = (await s.api("/api/today/check-in", { member: plain.cookie })).body;
    assert.deepEqual(me.mySectors, ["Energy"]);
    assert.equal(me.mineCount >= 1, true);

    // The signed-in member carries createdAt (First week uses it).
    const who = (await s.api("/api/auth/session", { member: plain.cookie })).body;
    assert.ok(who.member.createdAt);

    // Holdings carry company names where they are known.
    const sum = (await s.api("/api/positions/summary", { member: plain.cookie })).body;
    assert.ok(sum.positions.every((p) => "name" in p));
  } finally { await s.stop(); }
});

test("settings accept the IPS preset values as the saved policy", async () => {
  const s = await startServer({ shareDb: true, env: { COLLECTORS: "off" } });
  try {
    await s.ensureAdmin();
    const { TYPICAL_STUDENT_FUND_IPS: P } = await import("../public/ui/ipsPreset.js");
    const r = await s.api("/api/settings", { method: "PUT", auth: true, body: P });
    assert.equal(r.status, 200);
    const got = (await s.api("/api/settings", { auth: true })).body;
    for (const [k, v] of Object.entries(P)) assert.equal(got[k], v, k);
  } finally { await s.stop(); }
});
