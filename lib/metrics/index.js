// Fund numbers core (PR-03, decision D1): the ONE place that values holdings, computes weights,
// gains, the day's move and market dates. Holdings, Cockpit, Allocation, Today and the agent
// workflows all read these so the same holding shows the same value and weight everywhere.
//
// Rules:
// - Weights are fractions of total fund value (NAV) INCLUDING cash, unrounded. Round only for display
//   or for a policy comparison at the very end.
// - Price source: a live quote when there is one, else the last stored price. Every row says which
//   (`priceSource` "live" | "stored"), when it was priced (`asOf`) and whether it is `stale`.
// - Gains come from total cost (value / totalCost − 1), never from a rounded average cost.
// - Market dates are New York dates (a quote at 23:30 UTC in winter is still that day's session).
// Pure functions, no I/O, so they are unit-tested in test/metrics.test.js.

const NY = "America/New_York";
const fmtNY = new Intl.DateTimeFormat("en-CA", { timeZone: NY, year: "numeric", month: "2-digit", day: "2-digit" });

// "YYYY-MM-DD" in New York for a Date, ms timestamp or ISO string (default: now).
function marketDate(d = new Date()) {
  const t = d instanceof Date ? d : new Date(d);
  return Number.isNaN(t.getTime()) ? null : fmtNY.format(t);
}
const marketDateDaysAgo = (days, now = Date.now()) => marketDate(new Date(now - days * 864e5));

// Share classes of one company, so the position cap is checked on the company, not the ticker.
// Static on purpose: it must not depend on a name lookup that can fail (N-06).
const SHARE_CLASSES = {
  Alphabet: ["GOOG", "GOOGL"],
  "Berkshire Hathaway": ["BRK-A", "BRK-B"],
  "Fox Corporation": ["FOX", "FOXA"],
  "News Corp": ["NWS", "NWSA"],
  "Liberty Global": ["LBTYA", "LBTYB", "LBTYK"],
  "Liberty Broadband": ["LBRDA", "LBRDK"],
  "Formula One Group": ["FWONA", "FWONK"],
  "Brown-Forman": ["BF-A", "BF-B"],
  HEICO: ["HEI", "HEI-A"],
  Lennar: ["LEN", "LEN-B"],
  "Under Armour": ["UA", "UAA"],
  Zillow: ["Z", "ZG"],
  "Moog": ["MOG-A", "MOG-B"],
  "Bio-Rad": ["BIO", "BIO-B"],
  "Constellation Brands": ["STZ", "STZ-B"],
  "Comcast": ["CMCSA", "CMCSK"],
};
const CLASS_OF = Object.fromEntries(Object.entries(SHARE_CLASSES).flatMap(([co, syms]) => syms.map((s) => [s, co])));
const normSymbol = (s) => String(s || "").toUpperCase().trim().replace(/[./]/g, "-");
const companyOf = (symbol) => CLASS_OF[normSymbol(symbol)] || null;

const num = (v) => (v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

// Value each holding. positions: rows from the positions table ({ symbol, shares, lastPrice,
// marketValue, totalCost, avgCost, updatedAt }). quotes: lib/prices.latestPrices() shape
// ({ SYM: { price, date, time, previousClose } }). history (optional): { SYM: [{ date, close }] },
// used before the stored price when there is no quote.
function valuePositions(positions = [], quotes = {}, { history = null } = {}) {
  return positions.map((p) => {
    const shares = num(p.shares) || 0;
    const q = quotes?.[p.symbol];
    const live = !!q && num(q.price) > 0;
    let price, asOf;
    if (live) {
      price = Number(q.price);
      asOf = q.time || q.date || null;
    } else {
      const bar = (history?.[p.symbol] || []).filter((b) => num(b?.close) > 0).at(-1);
      const stored = num(p.lastPrice) > 0 ? Number(p.lastPrice) : shares && num(p.marketValue) ? Number(p.marketValue) / shares : null;
      price = bar ? bar.close : stored;
      asOf = bar ? bar.date : p.updatedAt || null;
    }
    const value = Number.isFinite(price) ? price * shares : num(p.marketValue) || 0;
    const totalCost = num(p.totalCost) || 0;
    const prev = live ? num(q.previousClose) : null;
    return {
      symbol: p.symbol, shares, price: Number.isFinite(price) ? price : null, value,
      priceSource: live ? "live" : "stored", asOf, stale: !live,
      totalCost,
      // Unrounded, from total cost (the stored avgCost is rounded to cents).
      avgCost: shares && totalCost ? totalCost / shares : num(p.avgCost),
      gainPct: gain(value, totalCost),
      previousClose: prev,
      dayChange: prev > 0 ? (price - prev) * shares : null,
      dayReturn: prev > 0 ? price / prev - 1 : null,
    };
  });
}

// Gain since purchase as a fraction of total cost; null when cost is unknown.
function gain(value, totalCost) {
  return Number.isFinite(value) && totalCost > 0 ? value / totalCost - 1 : null;
}

// Weights over NAV including cash. rows: valuePositions() output. Returns new rows with `weight`.
function weights(rows = [], cash = 0) {
  cash = num(cash) || 0;
  const invested = rows.reduce((s, r) => s + (r.value || 0), 0);
  const nav = invested + cash;
  return {
    nav, invested, cash,
    cashWeight: nav ? cash / nav : null,
    rows: rows.map((r) => ({ ...r, weight: nav ? (r.value || 0) / nav : null })),
  };
}

// valuePositions + weights + price coverage, the shape most callers want.
function valuation(positions, quotes, { cash = 0, history = null } = {}) {
  const w = weights(valuePositions(positions, quotes, { history }), cash);
  const live = w.rows.filter((r) => r.priceSource === "live").length;
  const asOf = w.rows.map((r) => r.asOf).filter(Boolean).sort().at(-1) || null;
  return { ...w, coverage: { live, total: w.rows.length }, asOf };
}

// The pinned "Cash" row every weight table shows, so weights total 100%.
const cashRow = (v) => ({ symbol: "Cash", isCash: true, value: v.cash, weight: v.cashWeight });

// Sector weights from unrounded values (sectorValue / NAV), plus the Cash row. rows need
// { symbol, value, sector }. "Unclassified" is a real bucket in the table but is excluded from
// breach checks (`checkable: false`); sectorDataUnavailable says the lookup failed.
function sectorWeights(rows = [], { nav, cash = 0, lookupFailed = 0 } = {}) {
  const by = {};
  for (const r of rows) {
    const sector = r.sector || "Unclassified";
    (by[sector] = by[sector] || { sector, value: 0, symbols: [] }).value += r.value || 0;
    by[sector].symbols.push(r.symbol);
  }
  const sectors = Object.values(by)
    .map((x) => ({ ...x, weight: nav ? x.value / nav : null, checkable: x.sector !== "Unclassified" }))
    .sort((a, b) => b.value - a.value);
  return {
    sectors,
    cash: { sector: "Cash", isCash: true, value: cash, weight: nav ? cash / nav : null, symbols: [] },
    sectorDataUnavailable: lookupFailed > 0,
    unclassified: by.Unclassified?.symbols.length || 0,
  };
}

// Same-company groups (2+ share classes held). Uses the static map first, then a shared
// non-empty name. rows need { symbol, value, weight } and optionally { name }.
function shareClassGroups(rows = []) {
  const groups = {};
  for (const r of rows) {
    const key = companyOf(r.symbol) || (r.name ? `name:${r.name}` : null);
    if (key) (groups[key] = groups[key] || []).push(r);
  }
  return Object.entries(groups).filter(([, g]) => g.length > 1).map(([key, g]) => {
    const company = key.startsWith("name:") ? key.slice(5) : key;
    return {
      company, symbols: g.map((r) => r.symbol), label: `${company} (${g.length} share classes)`,
      value: g.reduce((s, r) => s + (r.value || 0), 0), weight: g.reduce((s, r) => s + (r.weight || 0), 0),
    };
  });
}

// What the position cap is checked against: each holding, with share classes of one company
// combined into one entry (weights in whatever unit the rows use).
function capExposures(rows = []) {
  const groups = shareClassGroups(rows);
  const grouped = new Set(groups.flatMap((g) => g.symbols));
  return [
    ...rows.filter((r) => !grouped.has(r.symbol)).map((r) => ({ label: r.symbol, symbols: [r.symbol], weight: r.weight })),
    ...groups.map((g) => ({ label: g.label, symbols: g.symbols, weight: g.weight })),
  ];
}

// The fund's move today, on one basis everywhere: dollar change of holdings with a live
// previous close, as a fraction of yesterday's NAV (cash included).
function fundDay(rows = [], cash = 0) {
  const covered = rows.filter((r) => Number.isFinite(r.dayChange));
  const nav = rows.reduce((s, r) => s + (r.value || 0), 0) + (num(cash) || 0);
  if (!covered.length) return { change: null, pctOfNAV: null, covered: 0, total: rows.length };
  const change = covered.reduce((s, r) => s + r.dayChange, 0);
  const prevNav = nav - change;
  return { change, pctOfNAV: prevNav > 0 ? change / prevNav : null, covered: covered.length, total: rows.length };
}

module.exports = {
  marketDate, marketDateDaysAgo, SHARE_CLASSES, companyOf, normSymbol,
  valuePositions, gain, weights, valuation, cashRow, sectorWeights, shareClassGroups, capExposures, fundDay,
};
