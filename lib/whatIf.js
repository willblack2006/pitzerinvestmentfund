// What-if sandbox (E2, FD-7): hypothetical buys and sells applied IN MEMORY to today's valuation.
// Reuses lib/trades.evaluate (lib/metrics weights over NAV incl. cash, sector weights, share-class
// combined position cap, policy checks) so the numbers match the pre-trade gate. Nothing is saved.
const M = require("./metrics");
const trades = require("./trades");

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const MAX_TRADES = 25;

// base: [{ symbol, shares, price, value, sector }], cash, list: [{ symbol, side, shares, price? }],
// priceOf(symbol): market price for names not held. Returns before/after tables or errors per trade.
// Pricing: cash moves at the trade price; shares are always valued at the market price (the
// trade price only when there is no market price). So trading away from market doesn't show as
// NAV made or lost: that gap is reported on its own as `tradeVsMarket` (dollars, + = in the fund's
// favour) and nav.change excludes it (it is 0 for any set of trades).
function simulate({ base, cash, list, settings, priceOf = () => null, sectorOf = () => "Unclassified" }) {
  const errors = [];
  const cur = new Map(base.map((r) => [r.symbol, { ...r }]));
  let cashAfter = cash, tradeVsMarket = 0;
  const applied = [];
  (list || []).slice(0, MAX_TRADES).forEach((t, i) => {
    const symbol = M.normSymbol(t.symbol), side = t.side === "sell" ? "sell" : t.side === "buy" ? "buy" : null;
    const shares = Number(t.shares);
    const fail = (m) => errors.push({ index: i, symbol: symbol || null, error: m });
    if (!symbol || !/^[A-Z0-9-]{1,10}$/.test(symbol)) return fail("Enter a ticker.");
    if (!side) return fail("Choose buy or sell.");
    if (!isNum(shares) || !(shares > 0)) return fail("Shares must be greater than 0.");
    const row = cur.get(symbol);
    const mkt = isNum(row?.price) && row.price > 0 ? row.price : priceOf(symbol);
    const price = t.price !== undefined && t.price !== null && t.price !== "" ? Number(t.price) : mkt;
    if (!isNum(price) || !(price > 0)) return fail(`No price for ${symbol}. Enter one.`);
    const px = isNum(mkt) && mkt > 0 ? mkt : price; // what the shares are worth after the trade
    const gap = side === "sell" ? shares * (price - px) : shares * (px - price);
    if (side === "sell") {
      if (!row || shares > row.shares + 1e-9) return fail(`Only ${row ? row.shares : 0} ${symbol} held, can't sell ${shares}.`);
      const left = row.shares - shares;
      if (left <= 1e-9) cur.delete(symbol); else cur.set(symbol, { ...row, shares: left, value: left * px });
      cashAfter += shares * price;
    } else {
      const sh = (row?.shares || 0) + shares;
      cur.set(symbol, { symbol, shares: sh, price: px, value: sh * px, sector: row?.sector || sectorOf(symbol) });
      cashAfter -= shares * price;
    }
    tradeVsMarket += gap;
    applied.push({ symbol, side, shares, price, marketPrice: px, tradeVsMarket: gap });
  });
  const after = [...cur.values()].map((r) => ({ symbol: r.symbol, shares: r.shares, price: r.price, value: r.value, sector: r.sector }));
  const b = trades.evaluate(base, cash, settings), a = trades.evaluate(after, cashAfter, settings);
  const wMap = (ev) => Object.fromEntries(ev.wRows.map((r) => [r.symbol, r.weight]));
  const bw = wMap(b), aw = wMap(a), shares = (rows) => Object.fromEntries(rows.map((r) => [r.symbol, r.shares]));
  const bs = shares(base), as = shares(after);
  const symbols = [...new Set([...base.map((r) => r.symbol), ...after.map((r) => r.symbol)])].sort();
  const holdings = symbols.map((s) => ({ symbol: s, sharesBefore: bs[s] || 0, sharesAfter: as[s] || 0, weightBefore: bw[s] ?? 0, weightAfter: aw[s] ?? 0 }));
  holdings.push({ symbol: "Cash", isCash: true, weightBefore: b.cashPct, weightAfter: a.cashPct });
  const secNames = [...new Set([...b.sw.sectors.map((x) => x.sector), ...a.sw.sectors.map((x) => x.sector)])];
  const sectors = secNames.map((n) => {
    const x = b.sw.sectors.find((s) => s.sector === n), y = a.sw.sectors.find((s) => s.sector === n);
    return { sector: n, weightBefore: (x?.weight || 0) * 100, weightAfter: (y?.weight || 0) * 100, checkable: (y || x).checkable };
  }).sort((p, q) => q.weightAfter - p.weightAfter);
  sectors.push({ sector: "Cash", isCash: true, weightBefore: b.cashPct, weightAfter: a.cashPct });
  // Position cap exposure: share classes of one company combined (GOOG + GOOGL), rows stay separate above.
  const cap = (ev) => M.capExposures(ev.wRows).map((e) => ({ label: e.label, symbols: e.symbols, weight: e.weight }));
  const capB = cap(b), capA = cap(a);
  const capRows = capA.map((e) => ({ ...e, before: capB.find((x) => x.label === e.label)?.weight ?? 0, limit: settings.maxPositionPct ?? null, over: isNum(settings.maxPositionPct) && Math.round(e.weight * 10) / 10 > settings.maxPositionPct }))
    .sort((p, q) => q.weight - p.weight);
  const keys = new Set(b.checks.map((c) => c.key));
  return {
    applied, errors, nav: { before: b.nav, after: a.nav, change: a.nav - b.nav - tradeVsMarket }, tradeVsMarket, cash: { before: cash, after: cashAfter },
    holdings, sectors, capExposures: capRows,
    breaches: a.checks.map((c) => ({ rule: c.rule, detail: c.detail, isNew: !keys.has(c.key) })),
    breachesBefore: b.checks.map((c) => ({ rule: c.rule, detail: c.detail })),
    saved: false,
  };
}

async function run(list) {
  const adb = require("./db");
  const { sectorsFor } = require("./portfolio");
  const { latestPrices } = require("./prices");
  const { getSettings } = require("./settings");
  const [stored, settings] = await Promise.all([adb.many("SELECT * FROM positions"), getSettings()]);
  const extra = [...new Set((list || []).slice(0, MAX_TRADES).map((t) => M.normSymbol(t.symbol)).filter((s) => /^[A-Z0-9-]{1,10}$/.test(s)))];
  const all = [...new Set([...stored.map((p) => p.symbol), ...extra])];
  const [live, sectors] = await Promise.all([latestPrices(all).catch(() => ({})), sectorsFor(all)]);
  const v = M.valuation(stored, live, { cash: settings.cash });
  const sectorOf = (s) => sectors[s]?.sector || "Unclassified";
  const base = v.rows.map((r) => ({ symbol: r.symbol, shares: r.shares, price: r.price, value: r.value, sector: sectorOf(r.symbol) }));
  const out = simulate({ base, cash: v.cash, list, settings, priceOf: (s) => (live[s]?.price > 0 ? live[s].price : null), sectorOf });
  return { ...out, asOf: v.asOf, limits: { maxPositionPct: settings.maxPositionPct ?? null, maxSectorPct: settings.maxSectorPct ?? null, minCashPct: settings.minCashPct ?? null } };
}

module.exports = { simulate, run, MAX_TRADES };
