// The screener's field registry: every field a screen can filter, sort or show, in one place. The screener page,
// the server-side validator and (next) the plain-English screener and the agent screen tool all read this list,
// so a field is added once. Values are as the Finviz pull stores them: percentages in percent points (12.3 = 12.3%),
// money in dollars, ratios as plain numbers. `derive` fields are computed from other fields of the same row.
//
// type:  number (ops min, max, between) | enum (ops in, notIn; values come from the stored rows) | text (show only)
// unit:  usd (big dollar amounts), price, pct, x (a multiple), num, score, rank (0 to 100 within the sector)
// sectorRank: the field is the percentile rank of another field within its sector, computed over the whole universe.
const GROUPS = ["Scores", "Descriptive", "Valuation", "Dividends", "Growth", "Profitability", "Financial health", "Ownership", "Short interest", "Performance", "Technicals", "Analysts"];

const F = (key, label, group, unit, extra = {}) => ({ key, label, group, type: "number", unit, ...extra });
const FIELDS = [
  { key: "symbol", label: "Ticker", group: "Descriptive", type: "text" },
  { key: "name", label: "Company", group: "Descriptive", type: "text" },
  { key: "sector", label: "Sector", group: "Descriptive", type: "enum" },
  { key: "industry", label: "Industry", group: "Descriptive", type: "enum" },
  { key: "country", label: "Country", group: "Descriptive", type: "enum" },
  { key: "assetType", label: "Type", group: "Descriptive", type: "enum", help: "Stock (an operating company), ETF, or fund or other (closed-end funds, trusts, SPAC units). The screener shows stocks only unless you include funds." },
  { key: "index", label: "Index membership", group: "Descriptive", type: "enum", multi: true, help: "Major indexes the stock is in: S&P 500, NASDAQ 100 (NDX), Dow Jones (DJIA), Russell 2000 (RUT)." },
  { key: "optionable", label: "Has listed options", group: "Descriptive", type: "enum" },
  { key: "shortable", label: "Can be sold short", group: "Short interest", type: "enum" },
  F("marketCap", "Market cap", "Descriptive", "usd", { help: "Share price times shares outstanding." }),
  F("price", "Price", "Descriptive", "price"),
  F("volume", "Volume", "Descriptive", "num"),
  F("avgVolume", "Average volume", "Descriptive", "num", { help: "Average daily shares traded over 3 months." }),
  F("relVolume", "Relative volume", "Descriptive", "x", { help: "Today's volume divided by the average. 2 means twice the usual." }),
  F("sharesOutstanding", "Shares outstanding", "Descriptive", "num"),
  F("sharesFloat", "Shares float", "Descriptive", "num", { help: "Shares that trade freely, leaving out those held by insiders and big long-term holders." }),
  F("floatPct", "Float as % of shares", "Descriptive", "pct"),
  F("employees", "Employees", "Descriptive", "num"),

  F("pe", "P/E", "Valuation", "x", { help: "Price divided by the last 12 months of earnings per share. Blank when earnings are negative." }),
  F("forwardPe", "Forward P/E", "Valuation", "x", { help: "Price divided by next year's expected earnings per share." }),
  F("peg", "PEG", "Valuation", "x", { help: "P/E divided by the expected 5-year earnings growth rate. Under 1 can mean growth is cheap." }),
  F("ps", "P/S", "Valuation", "x", { help: "Market cap divided by the last 12 months of sales." }),
  F("pb", "P/B", "Valuation", "x", { help: "Price divided by book value per share." }),
  F("pCash", "P/Cash", "Valuation", "x"),
  F("pFcf", "P/FCF", "Valuation", "x", { help: "Market cap divided by free cash flow." }),
  F("eps", "EPS (TTM)", "Valuation", "price"),
  F("earningsYield", "Earnings yield", "Valuation", "pct", { help: "Earnings per share divided by price (P/E turned upside down). Higher is cheaper; easy to compare with bond yields.", derive: (r) => (r.pe > 0 ? 100 / r.pe : null) }),
  F("fcfYield", "Free cash flow yield", "Valuation", "pct", { help: "Free cash flow divided by market cap. Cash the business throws off for each dollar of its price; higher is cheaper.", derive: (r) => (r.pFcf > 0 ? 100 / r.pFcf : null) }),
  F("sales", "Sales (TTM)", "Valuation", "usd", { help: "Revenue over the last 12 months." }),
  F("income", "Net income (TTM)", "Valuation", "usd", { help: "Profit after all costs and taxes over the last 12 months. Negative is a loss." }),
  F("bookPerShare", "Book value per share", "Valuation", "price"),
  F("cashPerShare", "Cash per share", "Valuation", "price"),
  F("pePctile", "P/E rank in sector", "Valuation", "rank", { help: "Where the P/E sits among stocks in the same sector with a P/E: 0 is the cheapest, 100 the most expensive.", sectorRank: "pe" }),
  F("psPctile", "P/S rank in sector", "Valuation", "rank", { help: "Where the price-to-sales ratio sits in the sector: 0 is the cheapest, 100 the most expensive. Works for companies without profits.", sectorRank: "ps" }),

  F("dividendYield", "Dividend yield", "Dividends", "pct"),
  F("dividendAmount", "Dividend per share (yearly)", "Dividends", "price"),
  F("payoutRatio", "Payout ratio", "Dividends", "pct", { help: "Share of earnings paid out as dividends. Over 100% means paying more than it earns." }),

  F("epsGrowthThisYear", "EPS growth this year", "Growth", "pct"),
  F("epsGrowthNextYear", "EPS growth next year", "Growth", "pct", { help: "Analysts' expected growth in earnings per share next year." }),
  F("epsGrowthNext5y", "EPS growth next 5 years", "Growth", "pct", { help: "Analysts' expected yearly earnings growth over 5 years." }),
  F("epsGrowth5y", "EPS growth past 5 years", "Growth", "pct"),
  F("salesGrowth5y", "Sales growth past 5 years", "Growth", "pct"),
  F("epsGrowthQoq", "EPS growth, quarter vs a year ago", "Growth", "pct"),
  F("salesGrowthQoq", "Sales growth, quarter vs a year ago", "Growth", "pct"),
  F("epsNextQ", "EPS estimate next quarter", "Growth", "price"),

  F("roe", "Return on equity", "Profitability", "pct"),
  F("roa", "Return on assets", "Profitability", "pct"),
  F("roi", "Return on investment", "Profitability", "pct"),
  F("grossMargin", "Gross margin", "Profitability", "pct"),
  F("operatingMargin", "Operating margin", "Profitability", "pct"),
  F("profitMargin", "Net margin", "Profitability", "pct"),

  F("debtToEquity", "Debt / equity", "Financial health", "x", { help: "Total debt divided by shareholders' equity." }),
  F("ltDebtToEquity", "Long-term debt / equity", "Financial health", "x"),
  F("currentRatio", "Current ratio", "Financial health", "x", { help: "Current assets divided by current liabilities. Under 1 can mean tight cash." }),
  F("quickRatio", "Quick ratio", "Financial health", "x", { help: "Like the current ratio but without inventory: can it pay its near-term bills from cash and receivables?" }),

  F("insiderOwn", "Insider ownership", "Ownership", "pct"),
  F("insiderTrans", "Insider buying (6 months)", "Ownership", "pct", { help: "Change in insider shares over 6 months. Negative means net selling." }),
  F("instOwn", "Institutional ownership", "Ownership", "pct"),
  F("instTrans", "Institutional buying (3 months)", "Ownership", "pct"),

  F("shortFloat", "Short interest (% of float)", "Short interest", "pct"),
  F("shortRatio", "Days to cover", "Short interest", "x", { help: "Shares sold short divided by average daily volume." }),
  F("shortInterest", "Shares sold short", "Short interest", "num", { help: "Reported twice a month, so it lags by a week or two." }),

  F("changePct", "Change today", "Performance", "pct"),
  F("changeOpen", "Change from the open", "Performance", "pct"),
  F("open", "Open", "Performance", "price"), F("high", "Day high", "Performance", "price"), F("low", "Day low", "Performance", "price"), F("prevClose", "Previous close", "Performance", "price"),
  F("perfWeek", "Performance, week", "Performance", "pct"),
  F("perfMonth", "Performance, month", "Performance", "pct"),
  F("perfQuarter", "Performance, quarter", "Performance", "pct"),
  F("perfHalf", "Performance, half year", "Performance", "pct"),
  F("perfYtd", "Performance, year to date", "Performance", "pct"),
  F("perfYear", "Performance, year", "Performance", "pct"),

  F("beta", "Beta", "Technicals", "num", { help: "How much the stock moves with the market. 1 moves with it, 2 moves twice as much." }),
  F("rsi", "RSI (14 days)", "Technicals", "num", { help: "Momentum from 0 to 100. Over 70 is often called overbought, under 30 oversold." }),
  F("sma20", "Price vs 20-day average", "Technicals", "pct"),
  F("sma50", "Price vs 50-day average", "Technicals", "pct"),
  F("sma200", "Price vs 200-day average", "Technicals", "pct"),
  F("atr", "Average true range", "Technicals", "price", { help: "Typical daily price swing in dollars over 14 days." }),
  F("volatilityWeek", "Volatility, week", "Technicals", "pct", { help: "Average daily price range over the past week, as a % of price." }),
  F("volatilityMonth", "Volatility, month", "Technicals", "pct", { help: "Average daily price range over the past month, as a % of price. Lower means a calmer stock." }),
  F("gap", "Gap at the open", "Technicals", "pct"),
  F("high50d", "Distance from 50-day high", "Technicals", "pct"),
  F("low50d", "Distance from 50-day low", "Technicals", "pct"),
  F("high52w", "Distance from 52-week high", "Technicals", "pct", { help: "How far below its 52-week high it trades. -30 means 30% below." }),
  F("low52w", "Distance from 52-week low", "Technicals", "pct"),

  F("targetPrice", "Analyst target price", "Analysts", "price"),
  F("upside", "Upside to target", "Analysts", "pct", { help: "Analyst target price over the current price, minus 1.", derive: (r) => (r.targetPrice > 0 && r.price > 0 ? (r.targetPrice / r.price - 1) * 100 : null) }),
  F("analystRecom", "Analyst rating", "Analysts", "score", { help: "Average analyst rating from 1 (strong buy) to 5 (strong sell)." }),
  { key: "earningsDate", label: "Next earnings", group: "Analysts", type: "text" },
  F("daysToEarnings", "Days to next earnings", "Analysts", "num", { help: "Calendar days until the next earnings report. 0 to 7 means it reports this week.", derive: (r) => daysUntil(r.earningsDate) }),

  F("valueScore", "Value score", "Scores", "rank", { help: "0 to 100 against the same sector: how cheap the stock is on P/E, forward P/E, price to sales, price to free cash flow and price to book. 100 is the cheapest. Needs at least 2 of the 5.", score: "value" }),
  F("qualityScore", "Quality score", "Scores", "rank", { help: "0 to 100 against the same sector: return on equity, return on investment, net and gross margin, and low debt. 100 is the strongest business. Needs at least 3 of the 5.", score: "quality" }),
  F("growthScore", "Growth score", "Scores", "rank", { help: "0 to 100 against the same sector: expected EPS growth next year and next 5 years, the latest quarter's sales and EPS growth, and 5-year sales growth. 100 is the fastest grower. Needs at least 2 of the 5.", score: "growth" }),
  F("momentumScore", "Momentum score", "Scores", "rank", { help: "0 to 100 against the same sector: price change over 3, 6 and 12 months and the price against its 200-day average. 100 is the strongest trend. Needs at least 2 of the 4.", score: "momentum" }),
  { key: "ipoDate", label: "IPO date", group: "Descriptive", type: "text" },
];

// Days from today (UTC) to an earnings date as Finviz writes it ("1/29/2027 4:30:00 PM", "2027-01-29", "Jan 29, 2027").
// null when the text has no year or can't be read, or the date has passed.
function daysUntil(text, now = Date.now()) {
  const t = String(text || "").trim();
  if (!t || !/\d{4}/.test(t)) return null;
  const ms = Date.parse(t.replace(/\s+(AMC|BMO)$/i, ""));
  if (!Number.isFinite(ms)) return null;
  const d = Math.floor((ms - new Date(new Date(now).toISOString().slice(0, 10)).getTime()) / 864e5);
  return d >= 0 ? d : null;
}

// The four style scores: each component is ranked 0 to 100 within the sector (100 = best, so "low" components are
// flipped), and the score is the average of the components the stock has, when it has at least `min` of them.
// Only stocks are ranked (ETFs and funds have no score), and a sector needs 5 or more stocks with the component.
const SCORES = {
  value: { min: 2, parts: [["pe", "low"], ["forwardPe", "low"], ["ps", "low"], ["pFcf", "low"], ["pb", "low"]] },
  quality: { min: 3, parts: [["roe", "high"], ["roi", "high"], ["profitMargin", "high"], ["grossMargin", "high"], ["debtToEquity", "low"]] },
  growth: { min: 2, parts: [["epsGrowthNextYear", "high"], ["epsGrowthNext5y", "high"], ["salesGrowthQoq", "high"], ["epsGrowthQoq", "high"], ["salesGrowth5y", "high"]] },
  momentum: { min: 2, parts: [["perfQuarter", "high"], ["perfHalf", "high"], ["perfYear", "high"], ["sma200", "high"]] },
};
// Valuation multiples only count when positive (a negative P/E is a loss, not a bargain); debt/equity from zero up.
const usable = (k, v) => v != null && Number.isFinite(v) && (["pe", "forwardPe", "ps", "pFcf", "pb"].includes(k) ? v > 0 : k === "debtToEquity" ? v >= 0 : true);
const isStock = (r) => !r.assetType || r.assetType === "Stock";

function withScores(rows) {
  const stocks = rows.filter((r) => isStock(r) && r.sector);
  const pct = new Map();   // "key" -> Map(row -> 0..100, 100 = best)
  const keys = new Set(Object.values(SCORES).flatMap((s) => s.parts.map((p) => p.join(":"))));
  for (const pk of keys) {
    const [k, dir] = pk.split(":");
    const m = new Map(), bySector = new Map();
    for (const r of stocks) if (usable(k, r[k])) (bySector.get(r.sector) || bySector.set(r.sector, []).get(r.sector)).push(r);
    for (const list of bySector.values()) {
      if (list.length < 5) continue;
      list.sort((a, b) => a[k] - b[k]);
      list.forEach((r, i) => { const p = (i / (list.length - 1)) * 100; m.set(r, dir === "low" ? 100 - p : p); });
    }
    pct.set(pk, m);
  }
  for (const [name, s] of Object.entries(SCORES)) {
    const key = `${name}Score`;
    for (const r of rows) {
      const got = s.parts.map((p) => pct.get(p.join(":")).get(r)).filter((v) => v != null);
      r[key] = got.length >= s.min ? Math.round(got.reduce((a, b) => a + b, 0) / got.length) : null;
    }
  }
  return rows;
}

const BY_KEY = new Map(FIELDS.map((f) => [f.key, f]));
const field = (key) => BY_KEY.get(key) || null;
const DERIVED = FIELDS.filter((f) => f.derive);

// Adds derived fields to a stored row (in place) and returns it.
function withDerived(row) {
  for (const f of DERIVED) row[f.key] = f.derive(row);
  return row;
}

// Adds the within-sector percentile ranks (sectorRank fields) to a whole universe of rows, in place.
// 0 = lowest value in the sector, 100 = highest; rows with a blank value (or a sector of one) get null.
function withSectorRanks(rows) {
  for (const f of FIELDS.filter((x) => x.sectorRank)) {
    const bySector = new Map();
    for (const r of rows) {
      r[f.key] = null;
      const v = r[f.sectorRank];
      if (r.sector && v != null && Number.isFinite(v) && v > 0) (bySector.get(r.sector) || bySector.set(r.sector, []).get(r.sector)).push(r);
    }
    for (const list of bySector.values()) {
      if (list.length < 2) continue;
      list.sort((a, b) => a[f.sectorRank] - b[f.sectorRank]);
      list.forEach((r, i) => { r[f.key] = Math.round((i / (list.length - 1)) * 100); });
    }
  }
  return rows;
}

// Plain-English words the screener reads the same way every time (the fund's house definitions). The
// natural-language screener is told to use these and to say so; members see them as assumptions.
const HOUSE_TERMS = [
  { term: "cheap / undervalued / value", means: "P/E in the cheapest 30% of its sector", filters: [{ field: "pePctile", op: "max", value: 30 }] },
  { term: "expensive", means: "P/E in the most expensive 30% of its sector", filters: [{ field: "pePctile", op: "min", value: 70 }] },
  { term: "profitable", means: "net margin above 0%", filters: [{ field: "profitMargin", op: "min", value: 0 }] },
  { term: "quality", means: "return on equity at least 15%, debt/equity at most 1, net margin at least 10%", filters: [{ field: "roe", op: "min", value: 15 }, { field: "debtToEquity", op: "max", value: 1 }, { field: "profitMargin", op: "min", value: 10 }] },
  { term: "growth / growing fast", means: "EPS expected to grow at least 15% next year and sales up at least 10% on a year ago", filters: [{ field: "epsGrowthNextYear", op: "min", value: 15 }, { field: "salesGrowthQoq", op: "min", value: 10 }] },
  { term: "dividend payer / income", means: "dividend yield at least 2%", filters: [{ field: "dividendYield", op: "min", value: 2 }] },
  { term: "high short interest / heavily shorted", means: "short interest at least 15% of float", filters: [{ field: "shortFloat", op: "min", value: 15 }] },
  { term: "near highs", means: "within 5% of the 52-week high", filters: [{ field: "high52w", op: "min", value: -5 }] },
  { term: "beaten down / near lows", means: "at least 30% below the 52-week high", filters: [{ field: "high52w", op: "max", value: -30 }] },
  { term: "oversold / overbought", means: "RSI at most 30 / at least 70", filters: [] },
  { term: "liquid", means: "average volume at least 500,000 shares", filters: [{ field: "avgVolume", op: "min", value: 500000 }] },
  { term: "mega / large / mid / small / micro cap", means: "market cap over $200B / $10B to $200B / $2B to $10B / $300M to $2B / $50M to $300M", filters: [] },
];

// Size buckets as market-cap ranges in dollars (the same cut-offs Finviz uses).
const SIZES = { mega: [200e9, null], large: [10e9, 200e9], mid: [2e9, 10e9], small: [300e6, 2e9], micro: [50e6, 300e6], nano: [null, 50e6] };

module.exports = { FIELDS, GROUPS, SIZES, SCORES, HOUSE_TERMS, field, withDerived, withSectorRanks, withScores, isStock, daysUntil };
