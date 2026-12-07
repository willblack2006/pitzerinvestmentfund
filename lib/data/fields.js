// The screener's field registry: every field a screen can filter, sort or show, in one place. The screener page,
// the server-side validator and (next) the plain-English screener and the agent screen tool all read this list,
// so a field is added once. Values are as the Finviz pull stores them: percentages in percent points (12.3 = 12.3%),
// money in dollars, ratios as plain numbers. `derive` fields are computed from other fields of the same row.
//
// type:  number (ops min, max, between) | enum (ops in, notIn; values come from the stored rows) | text (show only)
// unit:  usd (big dollar amounts), price, pct, x (a multiple), num, score, rank (0 to 100 within the sector)
// sectorRank: the field is the percentile rank of another field within its sector, computed over the whole universe.
const GROUPS = ["Descriptive", "Valuation", "Dividends", "Growth", "Profitability", "Financial health", "Ownership", "Short interest", "Performance", "Technicals", "Analysts"];

const F = (key, label, group, unit, extra = {}) => ({ key, label, group, type: "number", unit, ...extra });
const FIELDS = [
  { key: "symbol", label: "Ticker", group: "Descriptive", type: "text" },
  { key: "name", label: "Company", group: "Descriptive", type: "text" },
  { key: "sector", label: "Sector", group: "Descriptive", type: "enum" },
  { key: "industry", label: "Industry", group: "Descriptive", type: "enum" },
  { key: "country", label: "Country", group: "Descriptive", type: "enum" },
  F("marketCap", "Market cap", "Descriptive", "usd", { help: "Share price times shares outstanding." }),
  F("price", "Price", "Descriptive", "price"),
  F("volume", "Volume", "Descriptive", "num"),
  F("avgVolume", "Average volume", "Descriptive", "num", { help: "Average daily shares traded over 3 months." }),
  F("relVolume", "Relative volume", "Descriptive", "x", { help: "Today's volume divided by the average. 2 means twice the usual." }),

  F("pe", "P/E", "Valuation", "x", { help: "Price divided by the last 12 months of earnings per share. Blank when earnings are negative." }),
  F("forwardPe", "Forward P/E", "Valuation", "x", { help: "Price divided by next year's expected earnings per share." }),
  F("peg", "PEG", "Valuation", "x", { help: "P/E divided by the expected 5-year earnings growth rate. Under 1 can mean growth is cheap." }),
  F("ps", "P/S", "Valuation", "x", { help: "Market cap divided by the last 12 months of sales." }),
  F("pb", "P/B", "Valuation", "x", { help: "Price divided by book value per share." }),
  F("pCash", "P/Cash", "Valuation", "x"),
  F("pFcf", "P/FCF", "Valuation", "x", { help: "Market cap divided by free cash flow." }),
  F("eps", "EPS (TTM)", "Valuation", "price"),
  F("pePctile", "P/E rank in sector", "Valuation", "rank", { help: "Where the P/E sits among stocks in the same sector with a P/E: 0 is the cheapest, 100 the most expensive.", sectorRank: "pe" }),
  F("psPctile", "P/S rank in sector", "Valuation", "rank", { help: "Where the price-to-sales ratio sits in the sector: 0 is the cheapest, 100 the most expensive. Works for companies without profits.", sectorRank: "ps" }),

  F("dividendYield", "Dividend yield", "Dividends", "pct"),
  F("payoutRatio", "Payout ratio", "Dividends", "pct", { help: "Share of earnings paid out as dividends. Over 100% means paying more than it earns." }),

  F("epsGrowthThisYear", "EPS growth this year", "Growth", "pct"),
  F("epsGrowthNextYear", "EPS growth next year", "Growth", "pct", { help: "Analysts' expected growth in earnings per share next year." }),
  F("epsGrowthNext5y", "EPS growth next 5 years", "Growth", "pct", { help: "Analysts' expected yearly earnings growth over 5 years." }),
  F("epsGrowth5y", "EPS growth past 5 years", "Growth", "pct"),
  F("salesGrowth5y", "Sales growth past 5 years", "Growth", "pct"),
  F("epsGrowthQoq", "EPS growth, quarter vs a year ago", "Growth", "pct"),
  F("salesGrowthQoq", "Sales growth, quarter vs a year ago", "Growth", "pct"),

  F("roe", "Return on equity", "Profitability", "pct"),
  F("roa", "Return on assets", "Profitability", "pct"),
  F("roi", "Return on investment", "Profitability", "pct"),
  F("grossMargin", "Gross margin", "Profitability", "pct"),
  F("operatingMargin", "Operating margin", "Profitability", "pct"),
  F("profitMargin", "Net margin", "Profitability", "pct"),

  F("debtToEquity", "Debt / equity", "Financial health", "x", { help: "Total debt divided by shareholders' equity." }),
  F("ltDebtToEquity", "Long-term debt / equity", "Financial health", "x"),
  F("currentRatio", "Current ratio", "Financial health", "x", { help: "Current assets divided by current liabilities. Under 1 can mean tight cash." }),

  F("insiderOwn", "Insider ownership", "Ownership", "pct"),
  F("insiderTrans", "Insider buying (6 months)", "Ownership", "pct", { help: "Change in insider shares over 6 months. Negative means net selling." }),
  F("instOwn", "Institutional ownership", "Ownership", "pct"),
  F("instTrans", "Institutional buying (3 months)", "Ownership", "pct"),

  F("shortFloat", "Short interest (% of float)", "Short interest", "pct"),
  F("shortRatio", "Days to cover", "Short interest", "x", { help: "Shares sold short divided by average daily volume." }),

  F("changePct", "Change today", "Performance", "pct"),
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
  F("high52w", "Distance from 52-week high", "Technicals", "pct", { help: "How far below its 52-week high it trades. -30 means 30% below." }),
  F("low52w", "Distance from 52-week low", "Technicals", "pct"),

  F("targetPrice", "Analyst target price", "Analysts", "price"),
  F("upside", "Upside to target", "Analysts", "pct", { help: "Analyst target price over the current price, minus 1.", derive: (r) => (r.targetPrice > 0 && r.price > 0 ? (r.targetPrice / r.price - 1) * 100 : null) }),
  F("analystRecom", "Analyst rating", "Analysts", "score", { help: "Average analyst rating from 1 (strong buy) to 5 (strong sell)." }),
  { key: "earningsDate", label: "Next earnings", group: "Analysts", type: "text" },
  { key: "ipoDate", label: "IPO date", group: "Descriptive", type: "text" },
];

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

module.exports = { FIELDS, GROUPS, SIZES, HOUSE_TERMS, field, withDerived, withSectorRanks };
