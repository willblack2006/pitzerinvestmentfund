process.env.FINVIZ_MIN_INTERVAL_MS = process.env.FINVIZ_MIN_INTERVAL_MS || "5"; // tests: do not wait the real 5 s between Finviz calls
// Trade validation, preview, pre-trade gate, ledger math, paste import and cash reconcile (PR-12).
const test = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("./helpers");
const rules = require("../lib/tradeRules");
const { compareCash } = require("../lib/trades");

let s, trader;
test.before(async () => {
  s = await startServer({ shareDb: true, env: { TRADE_GATE: "block" } }); // the test reads activity_log through s.dbOne (same Postgres database on the PG suite)
  trader = await s.createMember("Tess", { canTrade: true });
  await s.api("/api/settings", { method: "PUT", auth: true, body: { cash: 50000, voteQuorum: 1, voteThresholdPct: 50, maxPositionPct: null, maxSectorPct: null, minCashPct: null, maxPositions: null } });
});
test.after(async () => { await s?.stop(); });

const OV = { reason: "test fixture" };
const post = (body, opts = {}) => s.api("/api/transactions", { method: "POST", auth: true, body, ...opts });
const pos = async (sym) => (await s.api("/api/positions", { auth: true })).body.find((p) => p.symbol === sym);
const cash = async () => (await s.api("/api/settings", { auth: true })).body.cash;
// A pitch taken through the real lifecycle (the server caches reads, so tests don't write the db behind its back).
const approve = async (symbol, final = "approved") => {
  const p = (await s.api("/api/pitches", { method: "POST", auth: true, body: { symbol, direction: "buy", title: "t", thesis: "x", basePrice: 50, bullPrice: 70, bearPrice: 30, preMortem: "Fails if X.", killCriteria: "Sell if margins fall below 20%.", confidencePct: 60, horizonMonths: 12 } })).body;
  const act = (action, o = {}) => s.api(`/api/pitches/${p.id}/status`, { method: "POST", auth: true, body: { action }, ...o });
  if (final === "voting") return (await act("open")).status === 200 || assert.fail("open");
  assert.equal((await act("open")).status, 200);
  assert.equal((await s.api(`/api/pitches/${p.id}/vote`, { method: "POST", member: trader.cookie, body: { vote: "yes" } })).status, 200);
  assert.equal((await act("close")).status, 200);
  if (final === "executed") assert.equal((await act("executed")).status, 200);
};

test("validation: positive shares and price, no future dates, no overselling, clear messages", async () => {
  const msg = async (body, status = 400) => { const r = await post(body); assert.equal(r.status, status, JSON.stringify(r.body)); return r.body.error; };
  assert.match(await msg({ type: "buy", symbol: "ZZV", shares: 0, price: 10, override: OV }), /Shares must be greater than 0/);
  assert.match(await msg({ type: "buy", symbol: "ZZV", shares: 1, price: 0, override: OV }), /Price must be greater than 0/);
  assert.match(await msg({ type: "buy", symbol: "ZZV", shares: "abc", price: 5, override: OV }), /Shares must be greater than 0/);
  assert.match(await msg({ type: "buy", symbol: "ZZV", shares: 1, price: 5, amount: -2, override: OV }), /can't be negative/);
  assert.match(await msg({ type: "buy", symbol: "ZZV", shares: 1, price: 5, date: "2999-01-01", override: OV }), /in the future/);
  assert.match(await msg({ type: "buy", symbol: "ZZV", shares: 1, price: 5, date: "2026-02-30", override: OV }), /YYYY-MM-DD/);
  assert.match(await msg({ type: "dividend", symbol: "ZZV", amount: 0 }), /greater than 0/);
  assert.equal((await post({ type: "buy", symbol: "ZZV", shares: 80, price: 10, override: OV })).status, 201);
  assert.equal(await msg({ type: "sell", symbol: "ZZV", shares: 81, price: 10 }), "You only hold 80 ZZV.");
  assert.match(await msg({ type: "sell", symbol: "NOPEX", shares: 1, price: 10 }), /don't hold any NOPEX/);
  assert.equal(rules.validate({ type: "buy", date: "2020-01-01", symbol: "A", shares: 1, price: 1, amount: 0 }), undefined);
});

test("preview: cash, shares and weight before and after, nothing written", async () => {
  await post({ type: "buy", symbol: "ZZP", shares: 10, price: 100, override: OV });
  const c0 = await cash();
  const r = await s.api("/api/transactions/preview", { method: "POST", auth: true, body: { type: "buy", symbol: "ZZP", shares: 10, price: 100, amount: 4 } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.cash.before, c0);
  assert.equal(r.body.cash.after, c0 - 1004);
  assert.deepEqual(r.body.shares, { before: 10, after: 20 });
  assert.ok(r.body.weight.after > r.body.weight.before);
  const nav = r.body.nav.after;
  assert.ok(Math.abs(r.body.weight.after - ((await pos("ZZP")).shares * 100 + 1000) / nav * 100) < 0.01, "weight is over NAV incl. cash");
  assert.equal(await cash(), c0, "preview writes nothing");
  assert.equal((await pos("ZZP")).shares, 10);
  assert.equal((await s.api("/api/transactions/preview", { method: "POST", auth: true, body: { type: "sell", symbol: "ZZP", shares: 11, price: 1 } })).status, 400);
  assert.equal((await s.api("/api/transactions/preview", { method: "POST", member: trader.cookie, body: { type: "deposit", amount: 5 } })).body.cash.after, c0 + 5);
  assert.equal((await s.api("/api/transactions/preview", { method: "POST", body: { type: "deposit", amount: 5 } })).status, 401);
});

test("gate: warn-only by default records the trade and logs the warnings", async () => {
  const w = await startServer({});
  try {
    await w.ensureAdmin();
    const r = await w.api("/api/transactions", { method: "POST", auth: true, body: { type: "buy", symbol: "ZZW", shares: 1, price: 10 } });
    assert.equal(r.status, 201, r.text);
    const p = await w.api("/api/transactions/preview", { method: "POST", auth: true, body: { type: "buy", symbol: "ZZV", shares: 1, price: 10 } });
    assert.ok(p.body.gate.reasons.some((x) => x.code === "no_pitch"), "the preview still shows the warning");
  } finally { await w.stop(); }
});

test("gate: no approved pitch blocks; admin override needs a reason and is logged", async () => {
  const b = { type: "buy", symbol: "ZZG", shares: 1, price: 10 };
  const t = await post(b, { auth: false, member: trader.cookie });
  assert.equal(t.status, 409);
  assert.equal(t.body.code, "gate_blocked");
  assert.equal(t.body.canOverride, false);
  assert.ok(t.body.reasons.some((x) => x.code === "no_pitch"));
  assert.equal((await post({ ...b, override: OV }, { auth: false, member: trader.cookie })).status, 409, "a non-admin can't override");
  const a = await post(b);
  assert.equal(a.status, 409);
  assert.equal(a.body.canOverride, true);
  assert.equal((await post({ ...b, override: { reason: " " } })).status, 409);
  const ok = await post({ ...b, override: { reason: "Executed at Schwab before the vote was logged" } });
  assert.equal(ok.status, 201);
  const log = await s.dbOne("SELECT * FROM activity_log WHERE action = 'trade.override' ORDER BY id DESC LIMIT 1");
  assert.ok(log, "override logged");
  const d = JSON.parse(log.detail);
  assert.equal(d.symbol, "ZZG");
  assert.match(d.reason, /before the vote/);
  assert.equal(d.transactionId, ok.body.id);
  // Sells and dividends aren't pitch-gated.
  assert.equal((await post({ type: "sell", symbol: "ZZG", shares: 1, price: 11 })).status, 201);
  assert.equal((await post({ type: "deposit", amount: 1 })).status, 201);
  // An approved pitch clears a buy and is stamped on the entry; an executed one counts too.
  await approve("ZZH");
  const withPitch = await post({ type: "buy", symbol: "ZZH", shares: 1, price: 10 }, { auth: false, member: trader.cookie });
  assert.equal(withPitch.status, 201, withPitch.text);
  assert.ok(withPitch.body.pitchId);
  await approve("ZZI", "executed");
  assert.equal((await post({ type: "buy", symbol: "ZZI", shares: 1, price: 10 })).status, 201);
  await approve("ZZJ", "voting");
  assert.equal((await post({ type: "buy", symbol: "ZZJ", shares: 1, price: 10 })).status, 409, "a pitch still in voting doesn't count");
});

test("gate: a policy breach blocks even with a pitch, until an admin overrides", async () => {
  await approve("ZZK");
  await s.api("/api/settings", { method: "PUT", auth: true, body: { maxPositionPct: 1 } });
  try {
    const p = await s.api("/api/transactions/preview", { method: "POST", auth: true, body: { type: "buy", symbol: "ZZK", shares: 100, price: 100 } });
    assert.equal(p.body.gate.blocked, true);
    assert.ok(p.body.breaches.some((x) => x.rule === "Max position size"));
    assert.equal(p.body.weight.limit, 1);
    const blocked = await post({ type: "buy", symbol: "ZZK", shares: 100, price: 100 });
    assert.equal(blocked.status, 409);
    assert.ok(blocked.body.reasons.some((x) => x.code === "policy"));
    assert.equal((await post({ type: "buy", symbol: "ZZK", shares: 100, price: 100, override: OV })).status, 201);
    // An already-broken limit isn't pinned on a sell.
    assert.equal((await post({ type: "sell", symbol: "ZZK", shares: 50, price: 100 })).status, 201);
  } finally {
    await s.api("/api/settings", { method: "PUT", auth: true, body: { maxPositionPct: null } });
  }
});

test("ledger: buy fees are capitalised; deletes with dependents are refused; null basis can't make NaN", async () => {
  const buy = await post({ type: "buy", symbol: "ZZF", shares: 10, price: 100, amount: 10, date: "2026-03-01", override: OV });
  assert.equal(buy.status, 201);
  assert.equal((await pos("ZZF")).totalCost, 1010);
  assert.equal((await pos("ZZF")).avgCost, 101);
  const sell = await post({ type: "sell", symbol: "ZZF", shares: 4, price: 120, amount: 2, date: "2026-03-05" });
  assert.equal(sell.body.costBasis, 404);
  assert.equal(sell.body.realizedGain, 480 - 2 - 404);
  const del = await s.api(`/api/transactions/${buy.body.id}`, { method: "DELETE", auth: true });
  assert.equal(del.status, 409);
  assert.match(del.body.error, /1 later trade in ZZF depend on it/);
  assert.equal((await pos("ZZF")).shares, 6, "nothing changed");
  await s.dbRun("UPDATE transactions SET costBasis = NULL WHERE id = ?", [sell.body.id]);
  assert.equal((await s.api(`/api/transactions/${sell.body.id}`, { method: "DELETE", auth: true })).status, 204);
  const p = await pos("ZZF");
  assert.ok(Number.isFinite(p.totalCost) && Number.isFinite(p.avgCost), JSON.stringify(p));
  assert.equal((await s.api(`/api/transactions/${buy.body.id}`, { method: "DELETE", auth: true })).status, 204);
  assert.equal(await pos("ZZF"), undefined);
});

test("dividends: on a symbol no longer held stays in the ledger and is reported", async () => {
  const c0 = await cash();
  const r = await post({ type: "dividend", symbol: "ZZGONE", amount: 7.5 });
  assert.equal(r.status, 201);
  assert.match(r.body.warning, /no longer holds ZZGONE/);
  assert.equal(await cash(), c0 + 7.5);
});

test("paste import: parsing, per-row errors, all-or-nothing recording", async () => {
  const rows = rules.parsePaste("date\ttype\tsymbol\tshares\tprice\tfees\n2026-04-01\tBuy\tzzm\t10\t$5.50\t1\n4/2/2026,sell,ZZM,3,6,0\n2026-04-03,buy,ZZM,0,5,0\n2026-04-04,hold,ZZM,1,1,0\n2999-01-01,buy,ZZM,1,1,0");
  assert.equal(rows.length, 5);
  assert.deepEqual(rows[0].tx, { date: "2026-04-01", type: "buy", symbol: "ZZM", shares: 10, price: 5.5, amount: 1, note: "Pasted import" });
  assert.equal(rows[1].tx.date, "2026-04-02");
  assert.match(rows[2].errors[0], /Shares must be greater than 0/);
  assert.match(rows[3].errors[0], /isn't buy, sell/);
  assert.match(rows[4].errors[0], /in the future/);

  const text = "2026-04-01,buy,ZZM,10,5.5,1\n2026-04-02,sell,ZZM,3,6,0\n2026-04-03,sell,ZZM,20,6,0";
  const prev = await s.api("/api/transactions/import/preview", { method: "POST", auth: true, body: { text } });
  assert.equal(prev.status, 200);
  assert.equal(prev.body.valid, 2);
  assert.match(prev.body.rows[2].errors[0], /You only hold 7 ZZM/, "oversell is checked in order against the paste itself");
  assert.ok(prev.body.rows[0].warnings, "buy without a pitch is flagged");

  const c0 = await cash();
  const bad = await s.api("/api/transactions/import", { method: "POST", auth: true, body: { text, override: OV } });
  assert.equal(bad.status, 400);
  assert.equal(await pos("ZZM"), undefined, "nothing recorded");
  assert.equal(await cash(), c0);

  const gated = await s.api("/api/transactions/import", { method: "POST", auth: true, body: { text: text.split("\n").slice(0, 2).join("\n") } });
  assert.equal(gated.status, 409, "buys still need a pitch or an admin override");
  const ok = await s.api("/api/transactions/import", { method: "POST", auth: true, body: { text: text.split("\n").slice(0, 2).join("\n"), override: OV } });
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.body.count, 2);
  assert.equal((await pos("ZZM")).shares, 7);
  assert.equal(await cash(), c0 - 56 + 18);
});

test("reconcile cash: ledger since the last manual cash setting vs stored cash", async () => {
  const none = (await s.api("/api/transactions/reconcile", { auth: true })).body;
  assert.equal(none.available === true || /No manual cash/.test(none.reason), true);
  await s.api("/api/settings", { method: "PUT", auth: true, body: { cash: 1000 } });
  await new Promise((r) => setTimeout(r, 1100)); // activity_log and createdAt have 1 s resolution
  await post({ type: "deposit", amount: 250 });
  const r = (await s.api("/api/transactions/reconcile", { auth: true })).body;
  assert.equal(r.available, true);
  assert.equal(r.expected, 1250);
  assert.equal(r.stored, 1250);
  assert.equal(r.matches, true);
  assert.equal((await s.api("/api/transactions/reconcile", { member: (await s.createMember("Vic")).cookie })).status, 403);
  // A stored cash that drifted from the ledger is reported with the difference.
  const d = compareCash({ cash: 1000, at: "x" }, [{ type: "deposit", amount: 250 }, { type: "buy", shares: 1, price: 100, amount: 1 }], 1100);
  assert.equal(d.expected, 1149);
  assert.equal(d.difference, -49);
  assert.equal(d.matches, false);
});

test("13F: a filing under $1 per share overall reported in thousands", () => {
  const { valuesInThousands } = require("../lib/thirteenFLive");
  assert.equal(valuesInThousands([{ shares: 1000, value: 130 }, { shares: 500, value: 70 }]), true);
  assert.equal(valuesInThousands([{ shares: 1000, value: 130000 }]), false);
  assert.equal(valuesInThousands([]), false);
});

test("Finviz market cap (millions, no suffix) is stored in dollars", () => {
  const finviz = require("../lib/data/finviz");
  const rows = finviz.normalize('"No.","Ticker","Market Cap","P/E"\n"1","AAPL","5119251.46","39.25"\n"2","TINY","12.5","5"\n');
  assert.ok(Math.abs(rows[0].marketCap - 5119251.46e6) < 1);
  assert.equal(rows[1].marketCap, 12.5e6);
  assert.equal(finviz.capToDollars(3e12, "3T"), 3e12, "suffixed values are already dollars");
});
