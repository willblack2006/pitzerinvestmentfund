// lib/paperSeason.js (paper-trading I/O): seasons, orders, fills at the next open, cancels and the
// standings, including the shared Sharpe (B-14). Market data, the risk-free rate and notifications
// are stubbed before the module loads, so there is no network; the database is a temp file.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pif-paper-")), "p.db");
process.env.COLLECTORS = "off";

const adb = require("../lib/db");
const yahoo = require("../lib/sources/yahoo");
const benchmarks = require("../lib/benchmarks");
const prices = require("../lib/prices");
const fred = require("../lib/sources/fred");
const notifyMod = require("../lib/notify");
const { marketDate } = require("../lib/metrics");

// ---- stubs (set before lib/paperSeason destructures them) ----
const DAY = 864e5;
const dates = [];
for (let t = Date.now() - 50 * DAY; dates.length < 30; t += DAY) {
  const d = new Date(t);
  if (d.getUTCDay() % 6 !== 0 && marketDate(d) < marketDate()) dates.push(marketDate(d));
}
const wiggle = (i) => 1 + 0.004 * i + 0.01 * Math.sin(i * 1.7);
const bars = (base) => dates.map((date, i) => ({ date, open: base * wiggle(i), close: base * wiggle(i), adjClose: base * wiggle(i) }));
const quotes = { AAA: { price: 100, marketState: "CLOSED", marketCap: 5e10 }, BBB: { price: 50, marketState: "CLOSED", marketCap: 5e10 } };
const notes = [];
yahoo.getQuotes = async (syms) => Object.fromEntries(syms.filter((s) => quotes[s]).map((s) => [s, quotes[s]]));
yahoo.getCorporateActions = async () => ({ splits: [], dividends: [] });
yahoo.getChart = async () => [{ date: "2099-01-02", open: 101, close: 102 }]; // the next session's open
benchmarks.series = async () => bars(400);
prices.latestPrices = async (syms) => Object.fromEntries(syms.filter((s) => quotes[s]).map((s) => [s, { price: quotes[s].price }]));
prices.histories = async (syms) => Object.fromEntries(syms.map((s) => [s, bars(s === "AAA" ? 100 : 50)]));
fred.getRiskFree = async () => ({ observations: [], latest: 0.05, source: "fred" });
notifyMod.notify = async (ids, n) => { notes.push({ ids, ...n }); };

const S = require("../lib/paperSeason");

async function member(name) {
  return adb.one("INSERT INTO members (name, pinHash) VALUES (?, 'x') RETURNING id", [name]);
}
const reason = "Margins are recovering and the stock is cheap; wrong if sales fall.";

test("semesterName follows the academic calendar", () => {
  assert.equal(S.semesterName(new Date(2026, 1, 1)), "Spring 2026");
  assert.equal(S.semesterName(new Date(2026, 5, 15)), "Summer 2026");
  assert.equal(S.semesterName(new Date(2026, 8, 1)), "Fall 2026");
});

test("currentSeason starts one season and then reuses it", async () => {
  const a = await S.currentSeason();
  const b = await S.currentSeason();
  assert.equal(a.id, b.id);
  assert.equal(a.startingCash, 100000);
});

test("orders: closed market waits for the next open; fills at the open with the fee; cancels", async () => {
  const season = await S.currentSeason();
  const m = await member("Ana");
  const o = await S.placeOrder(season, m, { type: "buy", symbol: "aaa", shares: 10, reason });
  assert.equal(o.status, "pending");
  assert.equal(o.symbol, "AAA");
  assert.equal(o.fee, 0);
  // Validation: a buy needs a reason.
  await assert.rejects(S.placeOrder(season, m, { type: "buy", symbol: "AAA", shares: 1, reason: "cheap" }), (e) => e.status === 400);
  // A second order, then cancel it; only pending orders of your own can be cancelled.
  const o2 = await S.placeOrder(season, m, { type: "buy", symbol: "BBB", shares: 5, reason });
  const other = await member("Ben");
  await assert.rejects(S.cancelOrder(other.id, o2.id), (e) => e.status === 404);
  await S.cancelOrder(m.id, o2.id);
  assert.equal((await adb.one("SELECT status FROM paper_trades WHERE id = ?", [o2.id])).status, "cancelled");

  const r = await S.fillPending();
  assert.deepEqual(r, { filled: 1, cancelled: 0 });
  const row = await adb.one("SELECT * FROM paper_trades WHERE id = ?", [o.id]);
  assert.equal(row.status, "filled");
  assert.equal(row.price, 101);
  assert.equal(row.filledAt, "2099-01-02 14:30:00");
  assert.ok(row.fee > 0);
  assert.ok(notes.some((n) => /filled/.test(n.title)));
  await assert.rejects(S.cancelOrder(m.id, o.id), (e) => e.status === 409);
});

test("fillPending cancels an order that no longer fits the cash", async () => {
  const season = await S.currentSeason();
  const m = await member("Cy");
  const o = await S.placeOrder(season, m, { type: "buy", symbol: "AAA", shares: 240, reason });
  // Spend the cash in the meantime (a filled trade recorded directly).
  await adb.run("INSERT INTO paper_trades (seasonId, memberId, type, symbol, shares, price, fee, status, reason, filledAt) VALUES (?, ?, 'buy', 'BBB', 1900, 50, 0, 'filled', ?, ?)",
    [season.id, m.id, reason, `${dates[0]} 15:00:00`]);
  const r = await S.fillPending();
  assert.equal(r.cancelled, 1);
  const row = await adb.one("SELECT status, cancelReason FROM paper_trades WHERE id = ?", [o.id]);
  assert.equal(row.status, "cancelled");
  assert.match(row.cancelReason, /Not enough cash/);
});

test("standings: leaderboard, benchmark and the shared Sharpe vs the T-bill (B-14)", async () => {
  const season = await adb.one("INSERT INTO paper_seasons (name, startedAt) VALUES ('Test', ?) RETURNING *", [`${dates[0]} 13:00:00`]);
  const m = await member("Dee");
  for (const [sym, sh, px] of [["AAA", 200, 100], ["BBB", 400, 50]]) {
    await adb.run("INSERT INTO paper_trades (seasonId, memberId, type, symbol, shares, price, fee, status, reason, filledAt) VALUES (?, ?, 'buy', ?, ?, ?, 0, 'filled', ?, ?)",
      [season.id, m.id, sym, sh, px, reason, `${dates[0]} 15:00:00`]);
  }
  const st = await S.standings(season, { viewerId: m.id, bench: "SPY" });
  assert.equal(st.leaderboard.length, 1);
  const row = st.leaderboard[0];
  assert.equal(row.memberId, m.id);
  assert.equal(row.qualified, false); // 2 holdings < the 5 needed to be ranked
  assert.ok(Number.isFinite(row.returnPct));
  assert.ok(row.sharpe && typeof row.sharpe === "object");
  assert.equal(row.sharpe.rfSource, "fred");
  assert.ok(Math.abs(row.sharpe.rf - 0.05) < 1e-12);
  assert.ok(Number.isFinite(row.sharpe.value), "29 daily returns: Sharpe is shown");
  assert.equal(st.mine.risk.days, dates.length - 1);
  assert.equal(st.benchmark.label, "SPY");
  assert.ok(Math.abs(st.benchmark.returnPct - (wiggle(dates.length - 1) / wiggle(0) - 1)) < 1e-9);
  assert.equal(st.benchCurve.length, dates.length);
  assert.equal(st.mine.positions.length, 2);
});
