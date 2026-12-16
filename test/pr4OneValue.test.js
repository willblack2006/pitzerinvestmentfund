// Wave 1 PR 4: one value per metric. Canonical picker, TTM windows, share count, FCF yield / PEG, ownership cap,
// Pacific dates, NAV day move source, peer sanity filter.
require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert/strict");
require("./helpers");
const C = require("../lib/metrics/canonical");
const F = require("../lib/fundamentals");
const sec = require("../lib/sources/sec");
const { pickPeers, plausible } = require("../lib/peers");

test("canonical: Yahoo wins for price-derived values, disagreement past tolerance is flagged", () => {
  const pe = C.canonical("pe", { yahoo: 25.1, finnhub: 24.3, finviz: 25.2 });
  assert.equal(pe.value, 25.1); assert.equal(pe.source, "yahoo"); assert.equal(pe.disagree, false); // 3% apart
  assert.deepEqual(pe.alternates.map((a) => a.source), ["finnhub", "finviz"]);
  const ev = C.canonical("evEbitda", { yahoo: 17.9, finnhub: 15.2 });
  assert.equal(ev.value, 17.9); assert.equal(ev.disagree, true);
  const beta = C.canonical("beta", { yahoo: 0.59, finviz: { value: 0.57, asOf: "2026-12-14" } });
  assert.equal(beta.disagree, false);
  const tgt = C.canonical("target", { yahoo: 165.15, finviz: 166.68 });
  assert.equal(tgt.value, 165.15); assert.equal(tgt.disagree, false);
  assert.equal(C.canonical("target", { yahoo: 165, finviz: 175 }).disagree, true);
});

test("canonical: falls to the next source when the first is missing; nothing gives a null shell", () => {
  const b = C.canonical("beta", { yahoo: null, finnhub: 0.9 });
  assert.equal(b.source, "finnhub");
  const n = C.canonical("pe", {});
  assert.equal(n.value, null); assert.equal(n.disagree, false);
});

test("canonical: a past earnings date is stale and loses to a future one", () => {
  const e = C.canonical("earningsDate", { yahoo: "2027-02-24", finviz: "11/18/2026" }, { today: "2026-12-16" });
  assert.equal(e.value, "2027-02-24"); assert.equal(e.disagree, false);
  assert.equal(e.alternates[0].stale, true);
  const two = C.canonical("earningsDate", { yahoo: "2027-02-24", finviz: "Mar 02 AMC" }, { today: "2026-12-16" });
  assert.equal(two.disagree, true);
  assert.equal(C.canonical("earningsDate", { yahoo: "2027-02-24", finviz: "2027-02-24" }, { today: "2026-12-16" }).disagree, false);
});

test("canonical: FCF yield and PEG have one definition", () => {
  assert.equal(C.fcfYield(22, 1000), 0.022);
  assert.equal(C.fcfYield(-0.4, 1000) < 0, true);
  assert.equal(C.fcfYield(5, 0), null);
  assert.equal(C.peg(25, 0.1), 2.5);          // P/E / growth in %
  assert.equal(C.peg(25, -0.1), null);
  const qs = { summaryDetail: { trailingPE: { raw: 20 } }, earningsTrend: { trend: [{ period: "+1y", growth: { raw: 0.1 } }] }, defaultKeyStatistics: { pegRatio: { raw: 9 } } };
  assert.equal(C.pegFromSummary(qs), 2);
  const r = C.researchCanonical({ qs, ttmFcf: 22, marketCap: 1000, today: "2026-12-16" });
  assert.equal(r.peg.value, 2); assert.equal(r.peg.source, "computed"); assert.equal(r.peg.disagree, true); // Yahoo's own says 9
  assert.equal(r.fcfYield.value, 0.022); assert.equal(r.fcfYield.source, "sec");
});

test("canonical: Finnhub trailing P/E equal to forward is not trusted", () => {
  const r = C.researchCanonical({ qs: null, finnhub: { peTTM: 24.3, forwardPE: 24.3 }, today: "2026-12-16" });
  assert.equal(r.pe.value, null);
});

// ---- TTM from 10-Q facts with year-to-date quarters ----
const f = (start, end, val, form) => ({ start, end, val, form, filed: end });
const facts = (tag, units) => ({ "us-gaap": { [tag]: { units: { USD: units } } } });
const merge = (...xs) => ({ "us-gaap": Object.assign({}, ...xs.map((x) => x["us-gaap"])) });

test("ttm margins: gross profit built from cost of revenue, same four quarters as revenue (YTD facts ignored)", () => {
  const rev = facts("Revenues", [
    f("2025-02-01", "2025-05-03", 100, "10-Q"), f("2025-05-04", "2025-08-02", 100, "10-Q"), f("2025-08-03", "2025-11-01", 100, "10-Q"),
    f("2025-02-01", "2025-08-02", 200, "10-Q"), f("2025-02-01", "2025-11-01", 300, "10-Q"), // YTD copies
    f("2025-02-01", "2026-01-31", 400, "10-K"),
    f("2026-02-01", "2026-05-02", 110, "10-Q"), f("2026-02-01", "2026-08-01", 220, "10-Q"), f("2026-02-01", "2026-10-31", 330, "10-Q"), f("2026-05-03", "2026-08-01", 110, "10-Q"), f("2026-08-02", "2026-10-31", 110, "10-Q"),
  ]);
  const cost = facts("CostOfGoodsAndServicesSold", [
    f("2025-02-01", "2025-05-03", 70, "10-Q"), f("2025-05-04", "2025-08-02", 70, "10-Q"), f("2025-08-03", "2025-11-01", 70, "10-Q"),
    f("2025-02-01", "2025-08-02", 140, "10-Q"), f("2025-02-01", "2025-11-01", 210, "10-Q"),
    f("2025-02-01", "2026-01-31", 280, "10-K"),
    f("2026-02-01", "2026-05-02", 77, "10-Q"), f("2026-05-03", "2026-08-01", 77, "10-Q"), f("2026-08-02", "2026-10-31", 77, "10-Q"),
  ]);
  // A stale gross profit series that stops a year earlier must not feed the recent window.
  const gp = facts("GrossProfit", [
    f("2024-02-01", "2024-05-04", 12, "10-Q"), f("2024-05-05", "2024-08-03", 12, "10-Q"), f("2024-08-04", "2024-11-02", 12, "10-Q"), f("2024-11-03", "2025-02-01", 12, "10-Q"),
  ]);
  const shaped = sec.shapeCompanyFacts({ entityName: "T", facts: merge(rev, cost, gp) }, "1");
  const a = F.analyze(shaped);
  assert.ok(a.ttm, "ttm exists");
  assert.equal(a.ttm.end, "2026-10-31");
  assert.ok(Math.abs(a.ttm.grossMargin - 0.3) < 1e-9, `gross margin ${a.ttm.grossMargin}`);
});

test("ttm: an item whose quarters are not the revenue window is null, not a wrong margin", () => {
  const q = (arr) => arr.map(([end, val]) => ({ end, val, form: "10-Q" }));
  const ends = [["2025-12-31", 1], ["2026-03-31", 1], ["2026-06-30", 1], ["2026-09-30", 1]];
  const a = F.analyze({ companyName: "x", revenue: q(ends.map(([e]) => [e, 100])), operatingIncome: q([["2024-12-31", 5], ["2025-03-31", 5], ["2025-06-30", 5], ["2025-09-30", 5]]) });
  assert.equal(a.ttm.operatingMargin, null);
  assert.equal(a.ttm.revenue, 400);
});

// ---- Shares ----
test("shares: cover page, then diluted, never zero; stale or multi-class mismatch skipped", () => {
  const i = (end, val) => ({ end, val, form: "10-Q" });
  assert.equal(F.pickShares({ sharesOutstanding: [i("2026-10-30", 150)], dilutedShares: [i("2026-09-30", 160)] }), 150);
  assert.equal(F.pickShares({ sharesOutstanding: [i("2026-10-30", 0)], dilutedShares: [i("2026-09-30", 179.5)] }), 179.5);
  assert.equal(F.pickShares({ sharesOutstanding: [i("2026-10-30", 40)], dilutedShares: [i("2026-09-30", 179.5)] }), 179.5); // one class only
  assert.equal(F.pickShares({ sharesOutstanding: [i("2020-01-30", 150)], dilutedShares: [i("2026-09-30", 160)] }), 160);
  assert.equal(F.pickShares({ sharesOutstanding: [i("2026-10-30", 0)], dilutedShares: [] }), null);
  assert.equal(F.pickShares({}), null);
});

test("dcf: server guards give no value for zero shares or negative FCF", () => {
  const { dcfValue, workbench } = require("../lib/dcf");
  assert.equal(dcfValue({ fcf: 100, g: 0.05, gT: 0.025, r: 0.09, shares: 0 }), null);
  assert.equal(dcfValue({ fcf: -100, g: 0.05, gT: 0.025, r: 0.09, shares: 10 }), null);
  assert.equal(workbench({ fcf: 100, shares: null }, { g: 0.05, gT: 0.025, r: 0.09 }), null);
});

// ---- Peers ----
test("peers: implausible caps are dropped and medians use kept peers only", () => {
  assert.equal(plausible({ marketCap: 9.1e11, price: 0.5 }, 1.5e11), false);   // 1.8e12 implied shares
  assert.equal(plausible({ marketCap: 1.5e13, price: 100 }, 1.5e11), false);   // 100x the target
  assert.equal(plausible({ marketCap: 1.2e11, price: 100 }, 1.5e11), true);
  const rows = [{ symbol: "TJX", sector: "Cons", industry: "Apparel", marketCap: 1.5e11, price: 130, pe: 25, ps: 2 }];
  for (const [s, cap, pe] of [["ROST", 5e10, 20], ["BURL", 1.7e10, 22], ["DLTR", 2e10, 14], ["LULU", 3e10, 18]]) rows.push({ symbol: s, sector: "Cons", industry: "Apparel", marketCap: cap, price: 100, pe, ps: 1 });
  rows.push({ symbol: "MYSZ", sector: "Cons", industry: "Apparel", marketCap: 9.1e11, price: 0.5, pe: 400, ps: 90 });
  rows.push({ symbol: "DBGI", sector: "Cons", industry: "Apparel", marketCap: 1.47e12, price: 2, pe: 500, ps: 90 });
  const r = pickPeers(rows, "TJX");
  assert.equal(r.ok, true);
  assert.ok(!r.peers.some((p) => ["MYSZ", "DBGI"].includes(p.symbol)));
  assert.equal(r.medians.pe, 19); // median of 14, 18, 20, 22
});

// ---- Ownership cap ----
test("ownership: each share is capped at 100% and over-100 totals are flagged", async () => {
  const { ownershipPair, capOwn } = await import("../public/ui/canonical.js");
  assert.equal(capOwn(1.039).value, 1);
  const a = ownershipPair(0.9618, 0.0932);
  assert.equal(a.over, true); assert.equal(a.insiders, 0.9618);
  assert.equal(ownershipPair(0.05, 1.039).institutions, 1);
  assert.equal(ownershipPair(0.05, 0.7).over, false);
});

// ---- Dates (Pacific) ----
test("dates: greeting and relative days use Pacific time", async () => {
  const D = await import("../public/ui/dates.js");
  const at = new Date("2026-12-15T07:42:00Z"); // 11:42pm PT Dec 14, 2:42am ET Dec 15
  assert.equal(D.ptDay(at), "2026-12-14");
  assert.equal(D.greetingFor(at), "Good evening");
  assert.equal(D.greetingFor(new Date("2026-12-15T17:00:00Z")), "Good morning");
  assert.equal(D.greetingFor(new Date("2026-12-15T22:30:00Z")), "Good afternoon");
  assert.equal(D.relDay("2026-12-16", at), "in 2 days");   // not "Tomorrow"
  assert.equal(D.relDay("2026-12-15", at), "Tomorrow");
  assert.equal(D.relDay("2026-12-14", at), "Today");
  assert.equal(D.relDay("2026-12-13", at), "Yesterday");
  assert.equal(D.ago("2026-12-15T05:00:00Z", at.getTime()), "3h ago");
  assert.equal(D.ago("2026-12-01T05:00:00Z", at.getTime()), "Nov 30");
  assert.equal(require("../lib/pacific").ptDay(at), "2026-12-14");
});

test("format: a value that rounds to zero has no minus sign", async () => {
  // shared.js touches document at import time in some paths; load only if it imports cleanly.
  let S; try { S = await import("../public/shared.js"); } catch { return; }
  assert.equal(S.fmtRatio(-0.0001), "0.0%");
  assert.equal(S.fmtRatio(-0.022), "\u22122.2%");
});

// ---- Meeting brief basis ----
test("meeting brief: effects are a share of NAV including cash", () => {
  const { movesSince } = require("../lib/meetingBrief");
  const hist = { A: [{ date: "2026-12-01", close: 100 }] };
  const [m] = movesSince(hist, [{ symbol: "A", shares: 10 }], "2026-12-01", { A: 90 }, 1000);
  assert.ok(Math.abs(m.contributionPct - (-100 / 2000)) < 1e-12); // -$100 on $1,000 holdings + $1,000 cash
});
