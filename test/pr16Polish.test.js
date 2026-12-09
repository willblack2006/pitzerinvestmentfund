import test from "node:test";
import assert from "node:assert/strict";
import { chipMatch, chipCounts, sinceText, costBasisNote, stepSymbol } from "../public/ui/holdingsKit.js";
import { rangeStart, resolveRange, sliceRebased, plainReading } from "../public/ui/perfKit.js";
import { readDcfState, changedInputs, dcfHash } from "../public/ui/dcfState.js";
import { evidenceFor, stepEdition, pulledEnough } from "../public/ui/todayKit.js";

test("holdings chips", () => {
  const rows = [
    { symbol: "A", gain: 10, weight: 12, live: true, lastPrice: 1, totalCost: 100, marketValue: 110 },
    { symbol: "B", gain: -5, weight: 3, live: false, lastPrice: 1, totalCost: 10, marketValue: 100 },
  ];
  assert.equal(chipMatch("winners", rows[0]), true);
  assert.equal(chipMatch("losers", rows[1]), true);
  assert.equal(chipMatch("overcap", rows[0], { cap: 10 }), true);
  assert.equal(chipMatch("overcap", rows[0], { cap: null }), false);
  assert.equal(chipMatch("stale", rows[1]), true);
  assert.equal(chipMatch("lowbasis", rows[1]), true);
  assert.equal(chipCounts(rows, { cap: 10 }).winners, 1);
});

test("since text, basis note, stepping", () => {
  assert.match(sinceText("all"), /since purchase/);
  assert.equal(sinceText("ytd", { ytd: "2025-12-31" }), "since the 2025-12-31 close");
  const n = costBasisNote({ shares: 10, totalCost: 1000, marketValue: 1200 });
  assert.match(n.text, /total cost \$1,000\.00 \/ shares 10 = \$100\.00 avg/);
  assert.equal(n.lowBasis, false);
  assert.equal(costBasisNote({ shares: 10, totalCost: 10, marketValue: 1200 }).lowBasis, true);
  assert.equal(stepSymbol(["A", "B", "C"], "C", 1), "A");
  assert.equal(stepSymbol(["A", "B", "C"], "A", -1), "C");
});

test("date range math", () => {
  assert.equal(rangeStart("1m", "2026-03-31"), "2026-03-03");
  assert.equal(rangeStart("ytd", "2026-06-15"), "2026-01-01");
  assert.equal(rangeStart("all", "2026-06-15"), null);
  assert.deepEqual(resolveRange({ range: "1y", from: "2026-01-02", to: "" }, "2026-06-15"), { from: "2026-01-02", to: null, custom: true });
  const cut = sliceRebased(["2026-01-01", "2026-01-02", "2026-01-03"], [[100, 110, 121]], { from: "2026-01-02" });
  assert.deepEqual(cut.dates, ["2026-01-02", "2026-01-03"]);
  assert.ok(Math.abs(cut.series[0][1] - 110) < 1e-9);
});

test("plain readings", () => {
  assert.equal(plainReading("beta", { beta: 1.1 }), "Beta 1.1: the fund moved about 10% more than the market.");
  assert.match(plainReading("beta", { beta: 0.7 }), /30% less/);
  assert.equal(plainReading("beta", {}), "");
  assert.match(plainReading("maxDrawdown", { maxDrawdown: -0.25 }), /25%/);
});

test("DCF url state", () => {
  const defaults = { fcf: "100", g: "6.0", gT: "2.5", r: "9" };
  assert.deepEqual(readDcfState("#/research/X/valuation?dg=8&dr=10"), { g: "8", r: "10" });
  assert.equal(changedInputs({ g: "8", gT: "2.5", r: "9", fcf: "100" }, defaults), 1);
  assert.equal(dcfHash("#/research/X/valuation", { g: "8", gT: "2.5", r: "9", fcf: "100" }, defaults), "#/research/X/valuation?dg=8");
  assert.equal(dcfHash("#/research/X/valuation?dg=8", { g: "6", gT: "2.5", r: "9", fcf: "100" }, defaults), "#/research/X/valuation");
});

test("today kit", () => {
  const ev = evidenceFor("The S&P 500 slipped while NVDA led", [{ label: "S&P 500", symbol: "^GSPC", changePct: -0.4, price: 5000 }], { best: [{ symbol: "NVDA", changePct: 2 }], worst: [] });
  assert.equal(ev.length, 2);
  const eds = [{ date: "2026-12-09", slots: [{ key: "premarket", status: "ready" }, { key: "midday", status: "upcoming" }] }, { date: "2026-12-08", slots: [{ key: "premarket", status: "ready" }, { key: "postmarket", status: "ready" }] }];
  assert.deepEqual(stepEdition(eds, { date: "2026-12-09", slot: "premarket" }, -1), { date: "2026-12-08", slot: "postmarket" });
  assert.equal(stepEdition(eds, { date: "2026-12-09", slot: "premarket" }, 1), null);
  assert.equal(pulledEnough(10, 120, 0), true);
  assert.equal(pulledEnough(10, 50, 0), false);
});
