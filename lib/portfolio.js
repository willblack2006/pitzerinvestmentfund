const adb = require("./db");
const { sqlNow } = require("./db/time");
const yahoo = require("./sources/yahoo");
const { latestPrices } = require("./prices");
const { getSettings, setSettings } = require("./settings");
const benchmarks = require("./benchmarks");
const M = require("./metrics");
const rules = require("./tradeRules");

// ---- Transaction ledger: every buy/sell/dividend/cash movement updates positions + cash ----

// `q` is the open transaction (adb.tx) the writes belong to.
async function applyTransaction(q, t, direction = 1) {
  const s = await getSettings();
  let cash = s.cash;
  const now = sqlNow();
  const pos = t.symbol ? await q.one("SELECT * FROM positions WHERE symbol = ?", [t.symbol]) : null;
  const gross = t.shares * t.price;
  // Basis policy (N-12): a buy's commission/fees are CAPITALISED into totalCost (and so avgCost), as
  // brokers and tax lots treat them. A sell's fee reduces proceeds, so it lowers realizedGain.
  const buyCost = gross + (t.type === "buy" ? t.amount || 0 : 0);

  if (t.type === "buy") {
    if (direction === 1) {
      if (pos) {
        const shares = pos.shares + t.shares;
        const totalCost = pos.totalCost + buyCost;
        await q.run("UPDATE positions SET shares=?, totalCost=?, avgCost=?, lastPrice=?, marketValue=?, updatedAt=? WHERE id=?", [shares, totalCost, totalCost / shares, t.price, shares * t.price, now, pos.id]);
      } else {
        await q.run("INSERT INTO positions (symbol, shares, lastPrice, avgCost, totalCost, marketValue) VALUES (?, ?, ?, ?, ?, ?)", [t.symbol, t.shares, t.price, buyCost / t.shares, buyCost, gross]);
      }
    } else if (pos) {
      const shares = pos.shares - t.shares;
      if (shares <= 1e-9) await q.run("DELETE FROM positions WHERE id = ?", [pos.id]);
      else {
        const totalCost = Math.max(0, pos.totalCost - buyCost);
        await q.run("UPDATE positions SET shares=?, totalCost=?, avgCost=?, marketValue=?, updatedAt=? WHERE id=?", [shares, totalCost, totalCost / shares, shares * pos.lastPrice, now, pos.id]);
      }
    }
    cash -= direction * (gross + (t.amount || 0)); // amount on a buy = commission/fees
  } else if (t.type === "sell") {
    // A sell with no stored cost basis (old or hand-entered rows) falls back to the position's average
    // cost, or the sale price, so a reversal can never write NaN into totalCost.
    const costBasis = Number.isFinite(t.costBasis) ? t.costBasis : t.shares * (pos && pos.shares > 0 ? pos.totalCost / pos.shares : t.price);
    if (direction === 1) {
      if (!pos || pos.shares + 1e-9 < t.shares) throw Object.assign(new Error(`You only hold ${rules.fmtShares(pos?.shares || 0)} ${t.symbol}.`), { status: 400 });
      const shares = pos.shares - t.shares;
      if (shares <= 1e-9) await q.run("DELETE FROM positions WHERE id = ?", [pos.id]);
      else {
        const totalCost = pos.totalCost - costBasis;
        await q.run("UPDATE positions SET shares=?, totalCost=?, lastPrice=?, marketValue=?, updatedAt=? WHERE id=?", [shares, totalCost, t.price, shares * t.price, now, pos.id]);
      }
    } else {
      // Reverse a sell: restore the shares at their original cost basis.
      if (pos) {
        const shares = pos.shares + t.shares, totalCost = pos.totalCost + costBasis;
        await q.run("UPDATE positions SET shares=?, totalCost=?, avgCost=?, marketValue=?, updatedAt=? WHERE id=?", [shares, totalCost, totalCost / shares, shares * pos.lastPrice, now, pos.id]);
      } else {
        await q.run("INSERT INTO positions (symbol, shares, lastPrice, avgCost, totalCost, marketValue) VALUES (?, ?, ?, ?, ?, ?)", [t.symbol, t.shares, t.price, costBasis / t.shares, costBasis, t.shares * t.price]);
      }
    }
    cash += direction * (gross - (t.amount || 0));
  } else if (t.type === "dividend") {
    // A dividend on a symbol no longer held has no position row to credit. It still goes to cash and the
    // ledger (counted in /api/dividends "closedPositionDividends"); positions.divIncome is not invented.
    if (pos) await q.run("UPDATE positions SET divIncome = divIncome + ? WHERE id = ?", [direction * t.amount, pos.id]);
    cash += direction * t.amount;
  } else if (t.type === "deposit") {
    cash += direction * t.amount;
  } else if (t.type === "withdrawal" || t.type === "fee") {
    cash -= direction * t.amount;
  }
  await setSettings({ cash: Math.round(cash * 100) / 100 });
}

// Records one entry inside the open transaction `q`: validates against the live holdings, runs the
// optional pre-trade `gate(q, t)` (lib/trades.js) and applies it. Returns the saved row.
async function recordIn(q, input, gate) {
  const t = { amount: 0, shares: 0, price: 0, symbol: "", note: "", pitchId: null, createdBy: "", costBasis: null, realizedGain: null, ...input };
  const pos = t.symbol ? await q.one("SELECT * FROM positions WHERE symbol = ?", [t.symbol]) : null;
  rules.validate(t, { held: pos?.shares || 0 });
  if (gate) await gate(q, t);
  if (t.type === "sell") {
    t.costBasis = (pos.totalCost / pos.shares) * t.shares;
    t.realizedGain = t.shares * t.price - (t.amount || 0) - t.costBasis;
  }
  await applyTransaction(q, t, 1);
  const { id } = await q.one(`
    INSERT INTO transactions (date, type, symbol, shares, price, amount, note, pitchId, costBasis, realizedGain, createdBy)
    VALUES (@date, @type, @symbol, @shares, @price, @amount, @note, @pitchId, @costBasis, @realizedGain, @createdBy)
    RETURNING id
  `, t);
  // Cash flows in/out of the fund are what time-weighted return must strip out.
  if (t.type === "deposit" || t.type === "withdrawal") {
    await q.run(`INSERT INTO nav_history (date, totalValue, netFlow) VALUES (?, 0, ?)
      ON CONFLICT(date) DO UPDATE SET netFlow = nav_history.netFlow + excluded.netFlow`, [t.date, t.type === "deposit" ? t.amount : -t.amount]);
  }
  const saved = await q.one("SELECT * FROM transactions WHERE id = ?", [id]);
  if (t.type === "dividend" && !pos) saved.warning = `The fund no longer holds ${t.symbol}: the dividend is in the ledger and cash, not on a position.`;
  return saved;
}

const recordTransaction = (input, { gate } = {}) => adb.tx((q) => recordIn(q, input, gate));

// Several entries in ONE database transaction: any failure rolls the whole batch back and the error
// says which row (1-based) failed.
const recordMany = (list, { gate } = {}) => adb.tx(async (q) => {
  const out = [];
  for (let i = 0; i < list.length; i++) {
    try { out.push(await recordIn(q, list[i], gate)); } catch (e) { e.message = `Row ${i + 1}: ${e.message}`; e.row = i + 1; throw e; }
  }
  return out;
});

// Entries that later ones depend on can't be deleted: a buy or sell changes the average cost every
// later trade in that symbol was priced against, so removing it would silently misstate basis (N-12).
async function dependentsOf(t, q = adb) {
  if (!t.symbol || (t.type !== "buy" && t.type !== "sell")) return [];
  return q.many(`SELECT id, date, type, shares FROM transactions WHERE symbol = ? AND type IN ('buy','sell') AND id <> ?
    AND (date > ? OR (date = ? AND id > ?)) ORDER BY date, id`, [t.symbol, t.id, t.date, t.date, t.id]);
}

const deleteTransaction = (id) => adb.tx(async (q) => {
  const t = await q.one("SELECT * FROM transactions WHERE id = ?", [id]);
  if (!t) return null;
  const later = await dependentsOf(t, q);
  if (later.length) {
    const last = later.at(-1);
    throw Object.assign(new Error(`Can't delete this ${t.type}: ${later.length} later ${later.length === 1 ? "trade" : "trades"} in ${t.symbol} depend on it (latest: ${last.type} on ${last.date}). Delete the later ${later.length === 1 ? "one" : "ones"} first, newest first.`), { status: 409, code: "has_dependents" });
  }
  await applyTransaction(q, t, -1);
  if (t.type === "deposit" || t.type === "withdrawal") {
    await q.run("UPDATE nav_history SET netFlow = netFlow - ? WHERE date = ?", [t.type === "deposit" ? t.amount : -t.amount, t.date]);
  }
  await q.run("DELETE FROM transactions WHERE id = ?", [id]);
  return t;
});

// ---- Sectors / allocation / investment-policy compliance ----

async function sectorsFor(symbols) {
  const out = {};
  const queue = [...symbols];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const s = queue.shift();
      // A failed lookup is marked, so a Yahoo outage isn't mistaken for "Unclassified" holdings (N-05).
      try { out[s] = await yahoo.getSector(s); } catch { out[s] = { sector: "", industry: "", name: "", failed: true }; }
    }
  }));
  return out;
}

// `benchmark` overrides the fund's official one for the sector comparison (a member's own pick).
// Weights come from lib/metrics (NAV incl. cash, unrounded). Units here stay percent (0-100) as
// before; the fraction-based fields are on /api/positions and /api/cockpit.
async function allocation(benchmark = null) {
  const s = { ...(await getSettings()), ...(benchmark ? { benchmark } : {}) };
  const stored = await adb.many("SELECT * FROM positions ORDER BY symbol");
  const [sectors, live] = await Promise.all([
    sectorsFor(stored.map((p) => p.symbol)),
    latestPrices(stored.map((p) => p.symbol)).catch(() => ({})),
  ]);
  const v = M.valuation(stored, live, { cash: s.cash });
  // Compare with the fund's benchmark when it has a sector breakdown (equity ETFs and blends of
  // them); otherwise (bonds, single stocks, price indices) fall back to the S&P 500.
  let sectorSource = s.benchmark;
  let { weights: benchWeights, coverage } = await benchmarks.sectorWeights(s.benchmark).catch(() => ({ weights: {}, coverage: 0 }));
  if (!Object.keys(benchWeights).length) {
    sectorSource = "SPY";
    ({ weights: benchWeights, coverage } = await benchmarks.sectorWeights("SPY").catch(() => ({ weights: {}, coverage: 0 })));
  }

  const pct = (f) => (f === null ? 0 : f * 100);
  const rows = v.rows.map((r) => ({
    symbol: r.symbol, name: sectors[r.symbol]?.name || "", sector: sectors[r.symbol]?.sector || "Unclassified", industry: sectors[r.symbol]?.industry || "",
    value: r.value, weight: pct(r.weight), price: r.price, priceSource: r.priceSource, asOf: r.asOf, stale: r.stale,
  }));
  const sw = M.sectorWeights(rows, { nav: v.nav, cash: v.cash, lookupFailed: stored.filter((p) => sectors[p.symbol]?.failed).length });
  const sectorRows = sw.sectors
    .map((r) => ({ sector: r.sector, value: r.value, weight: pct(r.weight), symbols: r.symbols, checkable: r.checkable, benchmarkWeight: benchWeights[r.sector] ?? null, active: benchWeights[r.sector] !== undefined ? pct(r.weight) - benchWeights[r.sector] : null }))
    .sort((a, b) => b.weight - a.weight);
  // Benchmark sectors the fund has no exposure to at all.
  for (const [sector, w] of Object.entries(benchWeights)) {
    if (!sw.sectors.some((x) => x.sector === sector)) sectorRows.push({ sector, value: 0, weight: 0, symbols: [], checkable: true, benchmarkWeight: w, active: -w });
  }

  const cashPct = pct(v.cashWeight);
  // Policy limits compare the weight as displayed (0.1%), so "10.0% (limit 10%)" is never a breach.
  const shown = (w) => Math.round(w * 10) / 10;
  const has = (v) => v !== null && v !== undefined;
  // Share classes of one company count together against the position cap (GOOG + GOOGL).
  const exposures = M.capExposures(rows).map((e) => ({ ...e, symbol: e.symbols.length === 1 ? e.symbols[0] : undefined }));
  const checks = [
    ...exposures.filter((e) => has(s.maxPositionPct) && shown(e.weight) > s.maxPositionPct).map((e) => ({
      level: "breach", rule: "Max position size", detail: `${e.label} is ${e.weight.toFixed(1)}% of the fund (limit ${s.maxPositionPct}%).`, symbol: e.symbol,
    })),
    // "Unclassified" is not a sector: a lookup gap must not read as a concentration breach.
    ...sectorRows.filter((r) => r.checkable && has(s.maxSectorPct) && shown(r.weight) > s.maxSectorPct).map((r) => ({
      level: "breach", rule: "Max sector weight", detail: `${r.sector} is ${r.weight.toFixed(1)}% of the fund (limit ${s.maxSectorPct}%).`,
    })),
    has(s.minPositions) && rows.length < s.minPositions && { level: "breach", rule: "Minimum holdings", detail: `${rows.length} positions (policy minimum ${s.minPositions}).` },
    has(s.maxPositions) && rows.length > s.maxPositions && { level: "breach", rule: "Maximum holdings", detail: `${rows.length} positions (policy maximum ${s.maxPositions}).` },
    has(s.minCashPct) && shown(cashPct) < s.minCashPct && { level: "breach", rule: "Minimum cash", detail: `Cash is ${cashPct.toFixed(1)}% (policy minimum ${s.minCashPct}%).` },
    ...exposures.filter((e) => has(s.maxPositionPct) && shown(e.weight) > s.maxPositionPct * 0.85 && shown(e.weight) <= s.maxPositionPct).map((e) => ({
      level: "watch", rule: "Approaching position limit", detail: `${e.label} is ${e.weight.toFixed(1)}% (limit ${s.maxPositionPct}%).`, symbol: e.symbol,
    })),
  ].filter(Boolean);

  // Duplicate exposure: always noted, even without a cap (the cap itself is checked above).
  const groups = M.shareClassGroups(rows);
  for (const g of groups) {
    if (!(has(s.maxPositionPct) && shown(g.weight) > s.maxPositionPct)) {
      checks.push({ level: "watch", rule: "Same company, multiple tickers", detail: `${g.symbols.join(" + ")} are ${g.label}: ${g.weight.toFixed(1)}% combined.` });
    }
  }

  return { total: v.nav, nav: v.nav, invested: v.invested, cash: v.cash, cashPct, settings: s, positions: rows,
    cashRow: { symbol: "Cash", sector: "Cash", isCash: true, value: v.cash, weight: cashPct },
    sectors: sectorRows, cashSector: { ...sw.cash, weight: cashPct }, sectorDataUnavailable: sw.sectorDataUnavailable,
    shareClassGroups: groups, priceCoverage: v.coverage, pricesAsOf: v.asOf,
    checks, benchmark: s.benchmark, benchmarkLabel: benchmarks.label(s.benchmark),
    sectorBenchmark: sectorSource, sectorBenchmarkLabel: benchmarks.label(sectorSource), sectorCoverage: coverage };
}

// The fund valued now through lib/metrics: stored rows, settings and the valuation (live quotes
// with stored-price fallback, NAV-incl.-cash weights). Agents and the positions API read this.
async function currentValuation() {
  const [rows, settings] = await Promise.all([adb.many("SELECT * FROM positions ORDER BY symbol ASC"), getSettings()]);
  const live = await latestPrices(rows.map((r) => r.symbol)).catch(() => ({}));
  return { rows, settings, v: M.valuation(rows, live, { cash: settings.cash }) };
}

// ---- Daily valuation snapshot (for time-weighted performance) ----

let lastPricePersist = 0;

// Dated by the market's latest close (not the wall clock), so it can run any time — weekends,
// after a sleeping host wakes up — and repeated runs on the same day just refresh that row.
async function snapshot(date) {
  const s = await getSettings();
  const positions = await adb.many("SELECT symbol, shares, marketValue FROM positions");
  const comps = benchmarks.parse(s.benchmark);
  const prices = await latestPrices([...positions.map((p) => p.symbol), ...comps.map((c) => c.symbol), "SPY"]);
  date = date || prices.SPY?.date || M.marketDate();
  const detail = positions.map((p) => ({ symbol: p.symbol, shares: p.shares, value: prices[p.symbol]?.price ? prices[p.symbol].price * p.shares : null }));
  // Keep each holding's stored price current, so the fallback (used when live quotes are
  // unavailable) is never more than a day old. Throttled to every 30 minutes.
  if (Date.now() - lastPricePersist > 30 * 60 * 1000) {
    lastPricePersist = Date.now();
    const stamp = sqlNow();
    for (const p of positions) {
      const price = prices[p.symbol]?.price;
      if (price) await adb.run("UPDATE positions SET lastPrice = ?, marketValue = ?, updatedAt = ? WHERE symbol = ?", [price, price * p.shares, stamp, p.symbol]);
    }
  }
  // A NAV row is permanent input to time-weighted return, so never bake a stored (stale) price
  // into it: skip the day until every holding has a market price (N-10).
  const covered = detail.filter((d) => d.value !== null).length;
  if (covered < positions.length) return { date, skipped: true, reason: `prices missing for ${positions.length - covered} of ${positions.length} holdings`, covered, total: positions.length };
  const invested = detail.reduce((sum, p) => sum + p.value, 0);
  await adb.run(`
    INSERT INTO nav_history (date, totalValue, cash, benchmarkClose, positions) VALUES (@date, @totalValue, @cash, @benchmarkClose, @positions)
    ON CONFLICT(date) DO UPDATE SET totalValue = excluded.totalValue, cash = excluded.cash,
      benchmarkClose = excluded.benchmarkClose, positions = excluded.positions
  `, { date, totalValue: invested + s.cash, cash: s.cash, benchmarkClose: comps.length === 1 ? prices[comps[0].symbol]?.price ?? null : null, positions: JSON.stringify(detail) });
  return { date, totalValue: invested + s.cash };
}

// Time-weighted return from snapshots: each day's return strips out that day's net flow.
// The benchmark line comes from its own price history (so any benchmark or blend works, and
// changing the benchmark later re-draws the comparison for the whole period).
// Time-weighted return of the fund from the NAV ledger (D3: the fund's reported return). The NAV
// includes cash, and dividends land in cash, so this is a total return; benchSeries should be a
// total-return series too (lib/benchmarks.series uses adjusted closes).
// Flow convention (B-07): a day's net flow (deposits, withdrawals) is assumed to arrive at the
// END of that day, after the market move: idx *= (V_t − flow_t) / V_{t−1}. So a snapshot must
// already include that day's flows; a flow dated after the snapshot that already counted it
// would be taken out twice. Flows on days with no snapshot roll into the next valued day.
function twr(history, benchSeries = []) {
  // Fold cash flows recorded on days without a valuation into the next valued day, so a
  // deposit is never mistaken for investment gains.
  const rows = [];
  let pendingFlow = 0;
  for (const h of history) {
    if (h.totalValue > 0) { rows.push({ ...h, netFlow: (h.netFlow || 0) + pendingFlow }); pendingFlow = 0; }
    else pendingFlow += h.netFlow || 0;
  }
  if (rows.length < 2) return null;
  const benchOn = (date) => {
    let v = null;
    for (const p of benchSeries) { if (p.date <= date) v = p.close; else break; }
    return v;
  };
  const idxs = [100];
  for (let i = 1; i < rows.length; i++) idxs.push(idxs[i - 1] * (rows[i].totalValue - rows[i].netFlow) / rows[i - 1].totalValue);
  // Anchor the benchmark on the first snapshot it covers (H5): normally the first snapshot, but if
  // its history doesn't reach back that far the line starts at the first snapshot on or after its
  // first bar, level with the fund line there, instead of vanishing. benchStart says where.
  const k = rows.findIndex((r) => benchOn(r.date) !== null);
  const bK = k >= 0 ? benchOn(rows[k].date) : null;
  const series = rows.map((r, i) => {
    const b = i >= k && bK ? benchOn(r.date) : null;
    return { date: r.date, index: idxs[i], bench: b ? (b / bK) * idxs[k] : null };
  });
  const lastBench = series.at(-1).bench;
  return {
    series,
    totalReturn: idxs.at(-1) / 100 - 1,
    benchReturn: lastBench !== null ? lastBench / idxs[k] - 1 : null,
    benchStart: k >= 0 ? rows[k].date : null,
    // The fund over the benchmark's window, for a like-for-like comparison when it starts late.
    fundReturnSinceBenchStart: k >= 0 ? idxs.at(-1) / idxs[k] - 1 : null,
  };
}

module.exports = { recordTransaction, recordMany, deleteTransaction, allocation, currentValuation, snapshot, twr, sectorsFor };
