// E4 meetings and coverage: agenda + minutes (FD-24), idea pipeline (FD-11), coverage matrix (FD-12),
// pitch rubric (FD-25), decision journal (FD-26).
const test = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("./helpers");
const D = require("../lib/ideaDesk");
const MT = require("../lib/meetings");

test("agenda items are built from pitches, earnings, breaches and open actions with stable keys", () => {
  const items = MT.agendaItems({
    pitches: [{ id: 3, symbol: "AAA", direction: "buy", title: "Cheap", author: "Ann" }],
    earnings: [{ symbol: "BBB", date: "2026-12-12", hour: "amc" }],
    breaches: [{ rule: "Max position size", symbol: "CCC", detail: "CCC is 12%" }],
    openActions: [{ id: 9, text: "Read 10-K", assignee_name: "Bo", due_date: "2026-12-20", meeting_date: "2026-12-01" }],
  });
  assert.deepEqual(items.map((i) => i.kind), ["pitch", "earnings", "breach", "action"]);
  assert.deepEqual(items.map((i) => i.ref_key), ["pitch:3", "earn:BBB:2026-12-12", "breach:Max position size:CCC", "action:9"]);
  assert.equal(items[0].pitch_id, 3);
});

test("deriveStage follows held, pitch status, thesis and watchlist", () => {
  const f = (o) => D.deriveStage({ held: false, pitchStatus: null, hasThesis: false, onWatchlist: true, ...o });
  assert.equal(f({}), "idea");
  assert.equal(f({ hasThesis: true }), "researching");
  assert.equal(f({ pitchStatus: "draft" }), "pitch_drafted");
  assert.equal(f({ pitchStatus: "voting" }), "voted");
  assert.equal(f({ pitchStatus: "approved" }), "voted");
  assert.equal(f({ pitchStatus: "rejected" }), "passed");
  assert.equal(f({ pitchStatus: "executed", held: true }), "owned");
  assert.equal(f({ pitchStatus: "executed" }), "passed");
});

test("coverageRows flags uncovered and stale holdings", () => {
  const rows = D.coverageRows(
    [{ symbol: "A", sector: "Tech" }, { symbol: "B", sector: "" }, { symbol: "C", sector: "Energy" }],
    { A: [{ memberId: 1, name: "Ann", lastReviewed: "2026-12-01" }], C: [{ memberId: 2, name: "Bo", lastReviewed: "2026-01-01" }] },
    { A: "2026-12-01", C: "2026-01-01" }, "2026-12-09", 90);
  assert.equal(rows[0].stale, false); assert.equal(rows[0].uncovered, false); assert.equal(rows[0].ageDays, 8);
  assert.equal(rows[1].uncovered, true); assert.equal(rows[1].stale, true); assert.equal(rows[1].sector, "Unclassified");
  assert.equal(rows[2].stale, true); assert.equal(rows[2].uncovered, false);
});

test("rubricAverages and journalResult", () => {
  assert.equal(D.rubricAverages([]).overall, null);
  const a = D.rubricAverages([{ thesis: 5, valuation: 3, risks: 4, catalysts: 2, sizing: 1 }, { thesis: 3, valuation: 3, risks: 2, catalysts: 4, sizing: 5 }]);
  assert.equal(a.perCriterion.thesis, 4); assert.equal(a.overall, 3.2); assert.equal(a.count, 2);
  const buy = D.journalResult({ price_at_decision: 100, direction: "buy", review_date: "2026-01-01", expected_return_pct: 10 }, 120, "2026-12-09");
  assert.equal(buy.available, true); assert.ok(Math.abs(buy.decisionReturn - 0.2) < 1e-9); assert.equal(buy.right, true); assert.equal(buy.reviewDue, true);
  assert.ok(Math.abs(buy.vsExpectedPts - 10) < 1e-9);
  const sell = D.journalResult({ price_at_decision: 100, direction: "sell", review_date: "2027-01-01" }, 120, "2026-12-09");
  assert.equal(sell.right, false); assert.equal(sell.label, "So far");
  assert.equal(D.journalResult({ price_at_decision: null, direction: "buy", review_date: "2027-01-01" }, 120).available, false);
});

test("E4 API: sign-in required, meetings, minutes permissions, actions, pipeline, coverage, rubric, journal", async () => {
  const s = await startServer({ shareDb: true });
  try {
    for (const p of ["/api/meetings", "/api/meetings/actions", "/api/meetings/1", "/api/ideas/pipeline", "/api/coverage", "/api/pitches/1/rubric", "/api/journal"]) assert.equal((await s.api(p)).status, 401, p);
    assert.equal((await s.api("/api/meetings", { method: "POST", body: {} })).status, 401);

    const ann = await s.createMember("AnnE4");
    const bo = await s.createMember("BoE4");
    // a pitch in voting
    const pr = await s.api("/api/pitches", { method: "POST", member: ann.cookie, body: { symbol: "ZQE", direction: "buy", title: "E4 pitch", thesis: "t", preMortem: "pm", catalysts: "c", risks: "r", valuation: "v", baseCase: "b", basePrice: 10, sizePct: 2 } });
    assert.equal(pr.status, 201, pr.text);
    const pid = pr.body.id;
    await s.dbRun("UPDATE pitches SET status = 'voting' WHERE id = ?", [pid]);

    // member creates a meeting; the agenda holds the voting pitch
    const mk = await s.api("/api/meetings", { method: "POST", member: ann.cookie, body: { title: "Weekly", date: "2026-12-10" } });
    assert.equal(mk.status, 201, mk.text);
    const mid = mk.body.id;
    const pitchItem = mk.body.items.find((i) => i.kind === "pitch" && i.pitch_id === pid);
    assert.ok(pitchItem, "voting pitch is on the agenda");
    assert.ok(Array.isArray(mk.body.agenda_notes));
    assert.equal((await s.api("/api/meetings", { method: "POST", member: ann.cookie, body: { date: "nope" } })).status, 400);

    // only the author or an admin edits minutes
    const edit = (cookie, extra = {}) => s.api(`/api/meetings/${mid}/items/${pitchItem.id}`, { method: "PUT", member: cookie, body: { minutes: "Discussed.", decision: "Approve at 2%", vote_yes: 3, vote_no: 1, vote_abstain: 0, ...extra } });
    assert.equal((await edit(bo.cookie)).status, 403);
    const ok = await edit(ann.cookie);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.items.find((i) => i.id === pitchItem.id).decision, "Approve at 2%");
    assert.equal((await edit(null, {}).catch(() => ({ status: 0 }))).status === 200, false);
    assert.equal((await s.api(`/api/meetings/${mid}/items/${pitchItem.id}`, { method: "PUT", auth: true, body: { minutes: "Admin edit" } })).status, 200);
    // the split is hidden while voting is open
    assert.equal((await edit(ann.cookie, { copyPitchVotes: true })).status, 409);

    // action items: assign with a due date; assignee can tick it off, a bystander cannot
    const act = await s.api(`/api/meetings/${mid}/actions`, { method: "POST", member: ann.cookie, body: { text: "Pull the 10-K", assigneeId: bo.id, dueDate: "2026-12-17", itemId: pitchItem.id } });
    assert.equal(act.status, 201, act.text);
    const aid = act.body.actions[0].id;
    assert.equal(act.body.actions[0].assignee_name, "BoE4");
    assert.equal((await s.api(`/api/meetings/${mid}/actions`, { method: "POST", member: bo.cookie, body: { text: "x" } })).status, 403);
    assert.equal((await s.api(`/api/meetings/${mid}/actions`, { method: "POST", member: ann.cookie, body: { text: "x", dueDate: "bad" } })).status, 400);
    const carol = await s.createMember("CarolE4");
    assert.equal((await s.api(`/api/meetings/${mid}/actions/${aid}`, { method: "PUT", member: carol.cookie, body: { status: "done" } })).status, 403);
    assert.equal((await s.api(`/api/meetings/${mid}/actions/${aid}`, { method: "PUT", member: bo.cookie, body: { status: "done" } })).status, 200);
    const mine = await s.api("/api/meetings/actions?mine=1", { member: bo.cookie });
    assert.equal(mine.body.length, 0);
    // an open action from this meeting shows up on the next meeting's agenda
    await s.api(`/api/meetings/${mid}/actions/${aid}`, { method: "PUT", member: ann.cookie, body: { status: "open" } });
    const m2 = await s.api("/api/meetings", { method: "POST", member: bo.cookie, body: { date: "2026-12-17" } });
    assert.ok(m2.body.items.some((i) => i.kind === "action" && i.ref_key === `action:${aid}`));
    // custom item + delete rights
    assert.equal((await s.api(`/api/meetings/${m2.body.id}/items`, { method: "POST", member: bo.cookie, body: { title: "Any other business" } })).status, 201);
    assert.equal((await s.api(`/api/meetings/${m2.body.id}`, { method: "DELETE", member: ann.cookie })).status, 403);
    assert.equal((await s.api(`/api/meetings/${m2.body.id}`, { method: "DELETE", member: bo.cookie })).status, 200);
    assert.equal((await s.api("/api/meetings", { member: ann.cookie })).body.length >= 1, true);

    // rubric: blind while voting until you score; averages then shown
    const r0 = await s.api(`/api/pitches/${pid}/rubric`, { member: bo.cookie });
    assert.equal(r0.body.blind, true); assert.equal(r0.body.averages, null);
    assert.equal((await s.api(`/api/pitches/${pid}/rubric`, { method: "PUT", member: bo.cookie, body: { thesis: 5, valuation: 3, risks: 4, catalysts: 2, sizing: 9 } })).status, 400);
    const r1 = await s.api(`/api/pitches/${pid}/rubric`, { method: "PUT", member: bo.cookie, body: { thesis: 5, valuation: 3, risks: 4, catalysts: 2, sizing: 1 } });
    assert.equal(r1.status, 200); assert.equal(r1.body.blind, false); assert.equal(r1.body.averages.perCriterion.thesis, 5); assert.equal(r1.body.count, 1);
    await s.api(`/api/pitches/${pid}/rubric`, { method: "PUT", member: carol.cookie, body: { thesis: 3, valuation: 3, risks: 4, catalysts: 4, sizing: 5 } });
    assert.equal((await s.api(`/api/pitches/${pid}/rubric`, { member: bo.cookie })).body.averages.perCriterion.thesis, 4);

    // pipeline: derived from pitch/watchlist; manual moves are logged, auto moves logged too
    await s.api("/api/watchlist", { method: "POST", auth: true, body: { symbol: "ZQW" } });
    let pl = await s.api("/api/ideas/pipeline", { member: ann.cookie });
    const find = (pl, sym) => pl.body.stages.find((st) => st.cards.some((c) => c.symbol === sym))?.key;
    assert.equal(find(pl, "ZQE"), "voted");
    assert.equal(find(pl, "ZQW"), "idea");
    assert.equal((await s.api("/api/ideas/pipeline/move", { method: "POST", member: ann.cookie, body: { symbol: "ZQW", stage: "bogus" } })).status, 400);
    assert.equal((await s.api("/api/ideas/pipeline/move", { method: "POST", member: ann.cookie, body: { symbol: "ZQW", stage: "researching", note: "started" } })).status, 200);
    pl = await s.api("/api/ideas/pipeline", { member: ann.cookie });
    assert.equal(find(pl, "ZQW"), "researching");
    assert.ok(pl.body.log.some((l) => l.symbol === "ZQW" && l.to_stage === "researching" && l.moved_by === "AnnE4"));
    assert.equal((await s.api(`/api/pitches/${pid}/status`, { method: "POST", member: ann.cookie, body: { action: "withdraw" } })).status, 200);
    pl = await s.api("/api/ideas/pipeline", { member: ann.cookie });
    assert.equal(find(pl, "ZQE"), "passed");
    assert.ok(pl.body.log.some((l) => l.symbol === "ZQE" && l.to_stage === "passed" && l.moved_by === "auto"));

    // coverage: a held name with no coverer is uncovered, then covered; only admins assign others
    await s.api("/api/positions", { method: "POST", auth: true, body: { symbol: "ZQH", shares: 10, avgCost: 5, lastPrice: 6 } });
    let cv = await s.api("/api/coverage", { member: ann.cookie });
    let row = cv.body.rows.find((r) => r.symbol === "ZQH");
    assert.ok(row, JSON.stringify(cv.body.rows.map((r) => r.symbol))); assert.equal(row.uncovered, true); assert.equal(row.stale, true);
    assert.equal((await s.api("/api/coverage", { method: "PUT", member: ann.cookie, body: { symbol: "ZQH", memberId: bo.id, covered: true } })).status, 403);
    assert.equal((await s.api("/api/coverage", { method: "PUT", member: ann.cookie, body: { symbol: "ZQH", covered: true } })).status, 200);
    assert.equal((await s.api("/api/coverage/reviewed", { method: "POST", member: bo.cookie, body: { symbol: "ZQH" } })).status, 409);
    assert.equal((await s.api("/api/coverage/reviewed", { method: "POST", member: ann.cookie, body: { symbol: "ZQH" } })).status, 200);
    cv = await s.api("/api/coverage", { member: ann.cookie });
    row = cv.body.rows.find((r) => r.symbol === "ZQH");
    assert.equal(row.uncovered, false); assert.equal(row.stale, false); assert.equal(row.coverers[0].name, "AnnE4");

    // journal: executed trade -> entry with expected outcome + review date; result from shared metrics
    const tx = await s.api("/api/transactions", { method: "POST", auth: true, body: { type: "buy", symbol: "ZQH", shares: 1, price: 5, date: "2026-12-01", overrideReason: "test fixture" } });
    let jl = await s.api("/api/journal", { member: ann.cookie });
    const t = jl.body.missing.trades.find((x) => x.symbol === "ZQH");
    assert.ok(t, `trade not offered: ${tx.status} ${tx.text}`);
    assert.equal((await s.api("/api/journal", { method: "POST", member: ann.cookie, body: { transactionId: t.id, expectedOutcome: "", reviewDate: "2099-01-01" } })).status, 400);
    assert.equal((await s.api("/api/journal", { method: "POST", member: ann.cookie, body: { transactionId: t.id, expectedOutcome: "Rerates", reviewDate: "2000-01-01" } })).status, 400);
    const je = await s.api("/api/journal", { method: "POST", member: ann.cookie, body: { transactionId: t.id, expectedOutcome: "Rerates to 8", expectedReturnPct: 20, reviewDate: "2099-01-01" } });
    assert.equal(je.status, 201, je.text);
    assert.equal((await s.api("/api/journal", { method: "POST", member: ann.cookie, body: { transactionId: t.id, expectedOutcome: "again", reviewDate: "2099-01-01" } })).status, 409);
    jl = await s.api("/api/journal", { member: ann.cookie });
    const ent = jl.body.entries.find((e) => e.id === je.body.id);
    assert.equal(ent.price_at_decision, 5); assert.equal(ent.result.reviewDue, false);
    assert.equal(jl.body.missing.trades.some((x) => x.id === t.id), false);
    assert.equal((await s.api(`/api/journal/${je.body.id}`, { method: "PUT", member: bo.cookie, body: { reviewNote: "x" } })).status, 403);
    assert.equal((await s.api(`/api/journal/${je.body.id}`, { method: "PUT", member: ann.cookie, body: { reviewNote: "learned" } })).status, 200);
    assert.equal((await s.api(`/api/journal/${je.body.id}`, { method: "DELETE", auth: true })).status, 200);
  } finally { await s.stop(); }
});
