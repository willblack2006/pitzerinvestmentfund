process.env.FINVIZ_MIN_INTERVAL_MS = process.env.FINVIZ_MIN_INTERVAL_MS || "5";
// Wave 3B: research -> pitch -> vote -> trade -> tripwires -> review (lib/pitchLifecycle.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("./helpers");
const L = require("../lib/pitchLifecycle");
const { readiness } = require("../lib/pitchReadiness");
const { followThroughFor } = require("../lib/pitchReview");

// ---- Pure pieces ----

test("DCF block: value wins, else computed from inputs; unusable inputs give nothing", () => {
  const b = L.dcfBlock({ value: "123.456", fcf: 5e9, g: 0.08, gT: 0.025, r: 0.09 });
  assert.equal(b.value, 123.46);
  assert.match(b.note, /\$123\.46 per share/);
  assert.match(b.note, /8\.0% growth/);
  assert.match(b.note, /9\.0% discount rate/);
  const c = L.dcfBlock({ fcf: 1000, g: 0.05, gT: 0.02, r: 0.09, shares: 10, netCash: 0 });
  assert.ok(c.value > 0, "computed with the shared dcf math");
  assert.equal(L.dcfBlock({ fcf: -5, g: 0.05, gT: 0.02, r: 0.09, shares: 10 }), null, "negative FCF gives no value");
  assert.equal(L.dcfBlock(null), null);
});

test("size line is capped at the fund's position limit", () => {
  assert.deepEqual(L.sizeLine({ suggestedPct: 7 }, { maxPositionPct: 5 }), { suggestedPct: 5, capPct: 5 });
  assert.deepEqual(L.sizeLine({ suggestedPct: 3.5 }, { maxPositionPct: 5 }), { suggestedPct: 3.5, capPct: 5 });
  assert.deepEqual(L.sizeLine({ suggestedPct: null }, {}), { suggestedPct: null, capPct: null });
});

test("outcome math: cost with fees, value now, sales, return", () => {
  const m = L.outcomeMath([
    { date: "2026-01-05", type: "buy", shares: 10, price: 100, amount: 5 },
    { date: "2026-02-01", type: "buy", shares: 10, price: 110, amount: 0 },
    { date: "2026-03-01", type: "sell", shares: 5, price: 130, amount: 0, costBasis: 5 * 102.75 },
  ], 120);
  assert.equal(m.boughtShares, 20); assert.equal(m.shares, 15);
  assert.equal(m.cost, 2105);
  assert.equal(m.proceeds, 650);
  assert.equal(m.currentValue, 1800);
  assert.ok(Math.abs(m.returnPct - ((1800 + 650) / 2105 - 1)) < 1e-9);
  assert.equal(m.firstDate, "2026-01-05");
  assert.equal(L.outcomeMath([], 10).returnPct, null);
  assert.equal(L.outcomeMath([{ date: "2026-01-01", type: "buy", shares: 1, price: 10, amount: 0 }], null).returnPct, null);
});

test("window return uses the first bar on or after the start", () => {
  const bars = [{ date: "2026-01-02", close: 100 }, { date: "2026-01-06", close: 110 }, { date: "2026-02-01", close: 121 }];
  assert.ok(Math.abs(L.windowReturn(bars, "2026-01-03") - 0.1) < 1e-9, "starts at 01-06");
  assert.ok(Math.abs(L.windowReturn(bars, "2026-01-02") - 0.21) < 1e-9);
  assert.equal(L.windowReturn(bars, "2026-03-01"), null);
  assert.equal(L.windowReturn([], "2026-01-01"), null);
});

test("follow-through: target and stop and review date; 90 days when no horizon; none for sells", () => {
  const p = { id: 3, symbol: "ZZ", direction: "buy", createdAt: "2026-01-01 00:00:00", basePrice: 140, bearPrice: 80, killCriteria: "Sell if X", horizonMonths: null };
  const t = followThroughFor(p, "2026-06-01");
  assert.deepEqual(t.map((x) => x.kind).sort(), ["custom", "price_above", "price_below", "review_by"]);
  assert.equal(t.find((x) => x.kind === "review_by").dueDate, "2026-08-30");
  assert.equal(t.find((x) => x.kind === "price_above").value, 140);
  assert.deepEqual(followThroughFor({ ...p, direction: "sell" }), []);
  assert.equal(followThroughFor({ ...p, horizonMonths: 6 }, "2026-06-01").find((x) => x.kind === "review_by").dueDate, "2026-06-30");
});

test("a prefilled pitch passes the readiness checks like any other", () => {
  const filled = { thesis: "Cheap on DCF", basePrice: 150, valuation: "DCF value", risks: "- Risk: x", sizePct: 3 };
  assert.deepEqual(readiness(filled).missing.sort(), ["Confidence % and time horizon (so the call can be graded later)", "Pre-mortem", "What would make us sell, with a state and a date"].sort());
  const r = readiness({ ...filled, confidencePct: 60, horizonMonths: 12, preMortem: "x", killCriteria: "y" });
  assert.equal(r.ready, true);
  assert.equal(r.items.find((i) => i.key === "basePrice").done, true);
});

// ---- Server ----

let s, trader, admin;
test.before(async () => {
  s = await startServer({ shareDb: true });
  trader = await s.createMember("Tess", { canTrade: true });
  await s.api("/api/settings", { method: "PUT", auth: true, body: { cash: 500000, voteQuorum: 1, voteThresholdPct: 50, maxPositionPct: null, maxSectorPct: null, minCashPct: null, maxPositions: null } });
});
test.after(async () => { await s?.stop(); });

const post = (body, opts = {}) => s.api("/api/transactions", { method: "POST", auth: true, body, ...opts });
const get = (p, opts = {}) => s.api(p, { auth: true, ...opts });
async function newPitch(symbol, extra = {}) {
  return (await s.api("/api/pitches", { method: "POST", auth: true, body: { symbol, direction: "buy", title: "t", thesis: "Thesis text", basePrice: 50, bullPrice: 70, bearPrice: 30, preMortem: "Fails if X.", killCriteria: "Sell if margins fall below 20%.", confidencePct: 60, horizonMonths: 12, ...extra } })).body;
}
async function approve(symbol, extra = {}) {
  const p = await newPitch(symbol, extra);
  const act = (action) => s.api(`/api/pitches/${p.id}/status`, { method: "POST", auth: true, body: { action } });
  assert.equal((await act("open")).status, 200);
  assert.equal((await s.api(`/api/pitches/${p.id}/vote`, { method: "POST", member: trader.cookie, body: { vote: "yes" } })).status, 200);
  assert.equal((await act("close")).status, 200);
  return p;
}
const status = async (id) => (await get(`/api/pitches/${id}`)).body.status;
const wires = async (id) => (await get(`/api/pitches/${id}/review-draft`)).body.tripwires;

test("prefill: base fields, DCF inputs, why-cheap, desk and Ask sources", async () => {
  admin = (await s.dbOne("SELECT id FROM members WHERE isAdmin = 1 ORDER BY id")).id;
  await s.dbRun("INSERT INTO research_notes (symbol, thesis, targetPrice) VALUES (?, ?, ?)", ["ZPF", "Own thesis about ZPF.", 42]);
  const plain = (await get("/api/pitches/prefill/ZPF")).body;
  assert.equal(plain.symbol, "ZPF");
  assert.equal(plain.fields.thesis, "Own thesis about ZPF.");
  assert.equal(plain.fields.basePrice, 42);
  assert.equal(plain.sources.thesis.label, "Thesis tab");
  assert.ok(plain.links.some((l) => l.href === "#/research/ZPF"));

  const dcf = (await get("/api/pitches/prefill/ZPF?from=dcf&dcf=77.5&fcf=2000000000&g=0.08&gT=0.025&r=0.09")).body;
  assert.equal(dcf.fields.basePrice, 77.5, "DCF value becomes the target");
  assert.match(dcf.fields.valuation, /DCF value \$77\.50/);
  assert.match(dcf.fields.valuation, /\$2000M|growth/);
  assert.match(dcf.fields.valuation, /#\/research\/ZPF\/valuation/);
  assert.equal(dcf.sources.basePrice.label, "Valuation DCF");
  assert.equal(dcf.fields.thesis, "Own thesis about ZPF.");

  // Risks from the stored bear case
  await s.dbRun("INSERT INTO bear_cases (month, symbol, status, body) VALUES (?, ?, 'done', ?)", ["2026-12", "ZPF", JSON.stringify({ bearCase: "Demand could fall.", risks: ["Customer concentration"] })]);
  const withRisk = (await get("/api/pitches/prefill/ZPF?from=thesis")).body;
  assert.match(withRisk.fields.risks, /Bear case: Demand could fall/);
  assert.match(withRisk.fields.risks, /Customer concentration/);

  // Why-cheap: thesis only when no Thesis tab text; trap checks become risks
  const out = { verdict: "likely_value_trap", headline: "Cheap for a reason", summary: "Estimates are falling.", checks: [{ label: "Revisions", leans: "trap", finding: "EPS cut twice" }], questions: ["Why did margins fall?"] };
  await s.dbRun("INSERT INTO agent_runs (workflow, symbol, status, output) VALUES ('why_cheap', ?, 'done', ?)", ["ZQW", JSON.stringify(out)]);
  const wc = (await get("/api/pitches/prefill/ZQW?from=whycheap")).body;
  assert.match(wc.fields.thesis, /Cheap for a reason Estimates are falling/);
  assert.match(wc.fields.risks, /Revisions: EPS cut twice/);
  assert.match(wc.fields.risks, /Open question: Why did margins fall/);
  assert.equal(wc.sources.thesis.href, "#/why-cheap/ZQW");
  assert.ok(wc.links.some((l) => l.href === "#/why-cheap/ZQW"));
  const none = (await get("/api/pitches/prefill/ZNO?from=whycheap")).body;
  assert.ok(none.notes.some((n) => /No why-cheap/.test(n)));

  // Ask: only the asker's (or an admin's) own answer
  const run = await s.dbRun("INSERT INTO agent_runs (workflow, memberId, status, output) VALUES ('ask_pif', ?, 'done', ?)", [trader.id, JSON.stringify({ answer: "ZAA looks undervalued on cash flow." })]);
  const id = Number(run.lastInsertRowid ?? (await s.dbOne("SELECT MAX(id) AS id FROM agent_runs")).id);
  const mine = (await get(`/api/pitches/prefill/ZAA?from=ask&ref=${id}`, { auth: false, member: trader.cookie })).body;
  assert.match(mine.fields.thesis, /undervalued on cash flow/);
  const other = await s.createMember("Otto");
  const theirs = (await get(`/api/pitches/prefill/ZAA?from=ask&ref=${id}`, { auth: false, member: other.cookie })).body;
  assert.equal(theirs.fields.thesis, undefined, "someone else's Ask answer is not copied");

  // Desk idea
  const desk = await get("/api/pitches/prefill/ZPF?from=desk");
  assert.equal(desk.status, 200);
  assert.equal((await get("/api/pitches/prefill/BAD$")).status, 400);
});

test("pitch selector: many candidates need a choice; one is stamped; sells can link; bad links refused", async () => {
  const a = await approve("ZSE"), b = await approve("ZSE");
  const c = await get("/api/pitches/candidates/ZSE?type=buy");
  assert.deepEqual(c.body.candidates.map((x) => x.id), [b.id, a.id], "newest first");
  assert.equal(c.body.defaultId, null, "two fit: no default");
  const none = await post({ type: "buy", symbol: "ZSE", shares: 2, price: 10 });
  assert.equal(none.status, 201, none.text);
  assert.equal(none.body.pitchId, null, "no wrong-pitch guess with two candidates");
  const picked = await post({ type: "buy", symbol: "ZSE", shares: 2, price: 10, pitchId: a.id });
  assert.equal(picked.body.pitchId, a.id);
  const bad = await post({ type: "buy", symbol: "ZSE", shares: 1, price: 10, pitchId: 999999 });
  assert.equal(bad.status, 400);
  const other = await approve("ZSF");
  assert.equal((await post({ type: "buy", symbol: "ZSE", shares: 1, price: 10, pitchId: other.id })).status, 400, "pitch for another ticker");
  const sell = await post({ type: "sell", symbol: "ZSE", shares: 1, price: 12, pitchId: a.id });
  assert.equal(sell.status, 201, sell.text);
  assert.equal(sell.body.pitchId, a.id, "sells can be linked");
  assert.equal((await post({ type: "sell", symbol: "ZSE", shares: 1, price: 12 })).body.pitchId, null, "a sell with no choice and no sell pitch stays unlinked");

  const solo = await approve("ZSG");
  assert.equal((await get("/api/pitches/candidates/ZSG?type=buy")).body.defaultId, solo.id);
  assert.equal((await post({ type: "buy", symbol: "ZSG", shares: 1, price: 10 })).body.pitchId, solo.id, "one candidate is stamped automatically");
});

test("linked buy marks an approved pitch executed and seeds follow-through once", async () => {
  const p = await approve("ZEX", { basePrice: 60, bearPrice: 30 });
  assert.equal(await status(p.id), "approved");
  const seededAtApproval = await wires(p.id);
  assert.ok(seededAtApproval.length >= 4, `approval seeds tripwires (${seededAtApproval.length})`);
  const r = await post({ type: "buy", symbol: "ZEX", shares: 10, price: 20, pitchId: p.id });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.pitchExecuted, p.id);
  assert.equal(await status(p.id), "executed");
  assert.equal((await wires(p.id)).length, seededAtApproval.length, "executing does not duplicate tripwires");
  const kinds = (await wires(p.id)).map((w) => w.kind).sort();
  assert.deepEqual(kinds, ["custom", "price_above", "price_below", "review_by"]);
  assert.ok(await s.dbOne("SELECT 1 AS x FROM watchlist WHERE symbol = ?", ["ZEX"]), "symbol is on the fund watch list");
  // A second linked buy runs the seeding again and changes nothing.
  assert.equal((await post({ type: "buy", symbol: "ZEX", shares: 1, price: 21, pitchId: p.id })).body.pitchExecuted, undefined);
  assert.equal((await wires(p.id)).length, seededAtApproval.length);

  const o = (await get(`/api/pitches/${p.id}/outcome`)).body;
  assert.equal(o.trades.length, 2);
  assert.equal(o.boughtShares, 11);
  assert.equal(o.cost, 10 * 20 + 21);
  assert.equal(o.executedAt, o.trades[0].date);
});

test("review queue: a passed review date or tripped tripwire shows up; Write review makes a linked journal entry", async () => {
  const p = await approve("ZRV", { horizonMonths: 6 });
  await post({ type: "buy", symbol: "ZRV", shares: 4, price: 10, pitchId: p.id });
  assert.ok(!(await get("/api/pitches/review-due")).body.rows.some((r) => r.pitchId === p.id), "not due yet");
  await s.dbRun("UPDATE tripwires SET dueDate = '2026-01-01' WHERE pitchId = ? AND kind = 'review_by'", [p.id]);
  const due = (await get("/api/pitches/review-due")).body.rows.find((r) => r.pitchId === p.id);
  assert.ok(due, "review date passed");
  assert.match(due.reasons[0], /Review date 2026-01-01 has passed/);
  assert.ok((await get("/api/portfolio/review-queue")).body.pitchReviews.some((r) => r.pitchId === p.id), "also in the review queue response");

  await s.dbRun("UPDATE tripwires SET status = 'tripped', trippedDetail = 'Price hit the line' WHERE pitchId = ? AND kind = 'price_below'", [p.id]);
  const draft = (await get(`/api/pitches/${p.id}/review-draft`)).body;
  assert.match(draft.text, /Thesis: Thesis text/);
  assert.match(draft.text, /Trades: 4 shares bought for \$40\.00/);
  assert.match(draft.text, /tripped: Price hit the line/);
  assert.equal(draft.journalId, null);

  const w = await s.api(`/api/pitches/${p.id}/review`, { method: "POST", auth: true, body: { note: "" } });
  assert.equal(w.status, 201, w.text);
  assert.equal(w.body.kind, "review");
  assert.equal(w.body.pitch_id, p.id);
  assert.match(w.body.review_note, /Trades: 4 shares/);
  assert.equal((await s.api(`/api/pitches/${p.id}/review`, { method: "POST", auth: true, body: {} })).status, 409, "one review per pitch");
  assert.ok(!(await get("/api/pitches/review-due")).body.rows.some((r) => r.pitchId === p.id), "leaves the queue once written");
  const j = (await get("/api/journal")).body.entries.find((e) => e.pitch_id === p.id && e.kind === "review");
  assert.ok(j, "listed in the journal");
  assert.equal((await get(`/api/pitches/${p.id}/review-draft`)).body.journalId, j.id);
});
