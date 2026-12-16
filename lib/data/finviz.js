// Finviz Elite adapter: screener export (CSV). Treated as 1 request per 5 seconds (FINVIZ_MIN_INTERVAL_MS to change); bursts queue in order, they do not fail;
// a 429 carries Retry-After (and does not count against the limit). The token is FINVIZ_API_TOKEN (Render env).
// URL and auth parameter default to Finviz's documented CSV export and can be overridden without a deploy:
//   FINVIZ_EXPORT_URL (default https://elite.finviz.com/export.ashx), FINVIZ_AUTH_PARAM (default "auth").
// Parsing is by header name, so extra or reordered columns do not break it.
const { tag } = require("./license");

const { fetchTimeout } = require("../fetchTimeout");

// One request per interval, account-wide. Each caller reserves the next free slot synchronously, so concurrent
// bursts (quote_export backfill, probe, ticker page) wait their turn in order instead of failing.
const intervalMs = () => { const n = Number(process.env.FINVIZ_MIN_INTERVAL_MS); return Number.isFinite(n) && n >= 0 && process.env.FINVIZ_MIN_INTERVAL_MS !== undefined && process.env.FINVIZ_MIN_INTERVAL_MS !== "" ? n : 5000; };
let nextSlotAt = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function throttle() {
  const now = Date.now();
  const at = Math.max(now, nextSlotAt);
  nextSlotAt = at + intervalMs();
  if (at > now) await sleep(at - now);
}

// The token, read on every call. Strips whitespace and one pair of surrounding quotes (a value pasted as
// "abc" or with a trailing newline). Common misnamings are accepted so a near-miss in Render still works.
const TOKEN_VAR = "FINVIZ_API_TOKEN";
const ALIASES = ["FINVIZ_API_KEY", "FINVIZ_TOKEN", "FINVIZ_KEY", "FINVIZ_AUTH", "FINVIZ_ELITE_TOKEN"];
const clean = (v) => String(v ?? "").trim().replace(/^(['"])(.*)\1$/s, "$2").trim();

function token(env = process.env) {
  for (const name of [TOKEN_VAR, ...ALIASES]) {
    const v = clean(env[name]);
    if (v) return v;
  }
  return "";
}
const configured = () => !!token();

// Why there is no token, in words safe to show an admin: names only, never a value.
function keyProblem(env = process.env) {
  if (token(env)) return null;
  const raw = env[TOKEN_VAR];
  const others = Object.keys(env).filter((k) => /finviz/i.test(k) && k !== TOKEN_VAR);
  let msg = raw === undefined
    ? `${TOKEN_VAR} is missing: the server process has no environment variable with that exact name.`
    : `${TOKEN_VAR} is set but empty (${raw.length ? "only whitespace or quotes" : "zero characters"}).`;
  if (others.length) msg += ` Other Finviz variables this server sees: ${others.join(", ")}.`;
  msg += " In Render, add it under the web service's Environment tab, then save and redeploy.";
  return msg;
}

// `path` picks the export: export.ashx (screener, the default), quote_export.ashx (price history), news_export.ashx,
// insider_export.ashx. Each can be overridden with FINVIZ_EXPORT_URL / _QUOTE_URL / _NEWS_URL / _INSIDER_URL without a deploy.
async function fetchText(params, { fetchImpl, retries = 2, path: file = "export.ashx" } = {}) {
  const token_ = token();
  if (!token_) throw Object.assign(new Error(keyProblem()), { code: "NO_KEY" });
  const override = { "export.ashx": process.env.FINVIZ_EXPORT_URL, "quote_export.ashx": process.env.FINVIZ_QUOTE_URL, "news_export.ashx": process.env.FINVIZ_NEWS_URL, "insider_export.ashx": process.env.FINVIZ_INSIDER_URL }[file];
  const url = new URL(override || `https://elite.finviz.com/${file}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") url.searchParams.set(k, v);
  url.searchParams.set(process.env.FINVIZ_AUTH_PARAM || "auth", token_);
  for (let attempt = 0; ; attempt++) {
    await throttle();
    const res = await fetchTimeout(url.toString(), { headers: { "user-agent": "PIF/1.0" } }, { ms: 30000, maxBytes: 50e6, fetchImpl });
    if (res.status === 429 && attempt < retries) {
      await sleep((Number(res.headers.get("retry-after")) || 5) * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`Finviz ${res.status}`);   // never include the URL: it holds the token
    return res.text();
  }
}

// Minimal RFC 4180 parser: quoted fields, doubled quotes, CRLF.
function parseCsv(text) {
  const rows = [];
  let row = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// "1.5B" -> 1.5e9, "12.30%" -> 12.3, "-" -> null
function num(v) {
  if (v == null) return null;
  const s = String(v).trim().replace(/,/g, "");
  if (s === "" || s === "-") return null;
  const m = /^(-?\d+(?:\.\d+)?)\s*([KMBT%]?)$/i.exec(s);
  if (!m) return null;
  const mult = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 }[m[2].toUpperCase()] || 1;
  return Number(m[1]) * mult;
}

// Finviz header -> our field. Headers are matched after lowercasing and dropping everything but letters and digits,
// so the export's long names ("Return on Equity") and the screener's short ones ("ROE") both land on the same field.
const COLUMNS = {
  Ticker: "symbol", Company: "name", Sector: "sector", Industry: "industry", Country: "country", "Market Cap": "marketCap",
  "P/E": "pe", "Forward P/E": "forwardPe", PEG: "peg", "P/S": "ps", "P/B": "pb", "P/Cash": "pCash", "P/Free Cash Flow": "pFcf", "P/FCF": "pFcf",
  "Dividend Yield": "dividendYield", "Dividend %": "dividendYield", "Payout Ratio": "payoutRatio", "EPS (ttm)": "eps", EPS: "eps",
  "EPS growth this year": "epsGrowthThisYear", "EPS this Y": "epsGrowthThisYear", "EPS growth next year": "epsGrowthNextYear", "EPS next Y": "epsGrowthNextYear",
  "EPS growth past 5 years": "epsGrowth5y", "EPS past 5Y": "epsGrowth5y", "EPS growth next 5 years": "epsGrowthNext5y", "EPS next 5Y": "epsGrowthNext5y",
  "Sales growth past 5 years": "salesGrowth5y", "Sales past 5Y": "salesGrowth5y",
  "EPS growth quarter over quarter": "epsGrowthQoq", "EPS Q/Q": "epsGrowthQoq", "Sales growth quarter over quarter": "salesGrowthQoq", "Sales Q/Q": "salesGrowthQoq",
  "EPS growth qtr over qtr": "epsGrowthQoq", "Sales growth qtr over qtr": "salesGrowthQoq",
  "Insider Ownership": "insiderOwn", "Insider Own": "insiderOwn", "Insider Transactions": "insiderTrans", "Insider Trans": "insiderTrans",
  "Institutional Ownership": "instOwn", "Inst Own": "instOwn", "Institutional Transactions": "instTrans", "Inst Trans": "instTrans",
  "Short Float": "shortFloat", "Float Short": "shortFloat", "Short Ratio": "shortRatio",
  "Return on Assets": "roa", ROA: "roa", "Return on Equity": "roe", ROE: "roe", "Return on Investment": "roi", "Return on Investments": "roi", ROI: "roi", "Return on Invested Capital": "roi", ROIC: "roi",
  "Current Ratio": "currentRatio", "Curr R": "currentRatio", "LT Debt/Equity": "ltDebtToEquity", "Long Term Debt/Equity": "ltDebtToEquity", "LTDebt/Eq": "ltDebtToEquity", "Quick Ratio": "quickRatio", "Quick R": "quickRatio", "Total Debt/Equity": "debtToEquity", "Debt/Eq": "debtToEquity",
  "Gross Margin": "grossMargin", "Gross M": "grossMargin", "Operating Margin": "operatingMargin", "Oper M": "operatingMargin", "Profit Margin": "profitMargin", "Net Profit Margin": "profitMargin", "Profit M": "profitMargin",
  "Performance (Week)": "perfWeek", "Perf Week": "perfWeek", "Performance (Month)": "perfMonth", "Perf Month": "perfMonth", "Performance (Quarter)": "perfQuarter", "Perf Quart": "perfQuarter",
  "Performance (Half Year)": "perfHalf", "Perf Half": "perfHalf", "Performance (Year)": "perfYear", "Perf Year": "perfYear", "Performance (YTD)": "perfYtd", "Performance (Year To Date)": "perfYtd", "Perf YTD": "perfYtd",
  "Shares Outstanding": "sharesOutstanding", Outstanding: "sharesOutstanding", "Shares Float": "sharesFloat", Float: "sharesFloat",
  "Average True Range": "atr", ATR: "atr", "Volatility (Week)": "volatilityWeek", "Volatility W": "volatilityWeek", "Volatility (Month)": "volatilityMonth", "Volatility M": "volatilityMonth",
  "50-Day High": "high50d", "50D High": "high50d", "50-Day Low": "low50d", "50D Low": "low50d", "Change from Open": "changeOpen", Gap: "gap",
  Beta: "beta", "20-Day Simple Moving Average": "sma20", SMA20: "sma20", "50-Day Simple Moving Average": "sma50", SMA50: "sma50", "200-Day Simple Moving Average": "sma200", SMA200: "sma200",
  "52-Week High": "high52w", "52W High": "high52w", "52-Week Low": "low52w", "52W Low": "low52w", "Relative Strength Index (14)": "rsi", "RSI (14)": "rsi", RSI: "rsi",
  "Analyst Recom": "analystRecom", Recom: "analystRecom", "Average Volume": "avgVolume", "Avg Volume": "avgVolume", "Relative Volume": "relVolume", "Rel Volume": "relVolume",
  Price: "price", Change: "changePct", Volume: "volume", "Earnings Date": "earningsDate", Earnings: "earningsDate", "Target Price": "targetPrice", "IPO Date": "ipoDate",
  "Book value per share": "bookPerShare", "Book/sh": "bookPerShare", "Cash per share": "cashPerShare", "Cash/sh": "cashPerShare",
  Employees: "employees", "EPS estimate next quarter": "epsNextQ", "EPS next Q": "epsNextQ", Income: "income", Sales: "sales",
  Index: "index", Optionable: "optionable", Shortable: "shortable", "Short Interest": "shortInterest", "Float/Outstanding": "floatPct", "Float %": "floatPct",
  "Previous Close": "prevClose", "Prev Close": "prevClose", Open: "open", High: "high", Low: "low",
};

// The custom view's column numbers (c=) and the field each one is. The export returns columns in the order asked,
// so when a header name is new to us the position still says what the column is. "Dividend" is the one header that
// has meant two things (the yield in older exports, the dollar amount in column 75), so it is always read by number.
// Columns 71 and 72 (after-hours) are left out: the pull runs after the close and the app has its own quotes.
const COLUMN_IDS = {
  1: "symbol", 2: "name", 3: "sector", 4: "industry", 5: "country", 6: "marketCap", 7: "pe", 8: "forwardPe", 9: "peg", 10: "ps", 11: "pb", 12: "pCash",
  13: "pFcf", 14: "dividendYield", 15: "payoutRatio", 16: "eps", 17: "epsGrowthThisYear", 18: "epsGrowthNextYear", 19: "epsGrowth5y", 20: "epsGrowthNext5y",
  21: "salesGrowth5y", 22: "epsGrowthQoq", 23: "salesGrowthQoq", 24: "sharesOutstanding", 25: "sharesFloat", 26: "insiderOwn", 27: "insiderTrans", 28: "instOwn",
  29: "instTrans", 30: "shortFloat", 31: "shortRatio", 32: "roa", 33: "roe", 34: "roi", 35: "currentRatio", 36: "quickRatio", 37: "ltDebtToEquity", 38: "debtToEquity",
  39: "grossMargin", 40: "operatingMargin", 41: "profitMargin", 42: "perfWeek", 43: "perfMonth", 44: "perfQuarter", 45: "perfHalf", 46: "perfYear", 47: "perfYtd",
  48: "beta", 49: "atr", 50: "volatilityWeek", 51: "volatilityMonth", 52: "sma20", 53: "sma50", 54: "sma200", 55: "high50d", 56: "low50d", 57: "high52w", 58: "low52w",
  59: "rsi", 60: "changeOpen", 61: "gap", 62: "analystRecom", 63: "avgVolume", 64: "relVolume", 65: "price", 66: "changePct", 67: "volume", 68: "earningsDate",
  69: "targetPrice", 70: "ipoDate", 73: "bookPerShare", 74: "cashPerShare", 75: "dividendAmount", 76: "employees", 77: "epsNextQ", 78: "income", 79: "index",
  80: "optionable", 81: "prevClose", 82: "sales", 83: "shortable", 84: "shortInterest", 85: "floatPct", 86: "open", 87: "high", 88: "low",
};
const BY_NUMBER_ONLY = new Set(["dividend"]);
const headerKey = (h) => String(h || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const BY_KEY = Object.fromEntries(Object.entries(COLUMNS).map(([h, f]) => [headerKey(h), f]));
const TEXT = new Set(["symbol", "name", "sector", "industry", "country", "earningsDate", "ipoDate", "index", "optionable", "shortable"]);
// Big counts the export gives in millions with no suffix, like Market Cap (inferred from Market Cap; check the
// Data health probe's sample row): shares outstanding and float, sales, net income, shares short.
const MILLIONS = ["sharesOutstanding", "sharesFloat", "sales", "income", "shortInterest"];

// Finviz exports Market Cap in millions with no suffix (AAPL "5119251.46" = $5.12T, checked against the
// 2026-12-09 diagnostics file) and Average Volume in thousands with no suffix (a stored ratio of 1458x "usual volume"
// on a Volume column that is plain shares). We store dollars and shares everywhere. A K/M/B/T suffix means the
// number is already in full units, so only unsuffixed cells are scaled, whatever their size: a $9.97M company is
// "9.97" and must become 9,970,000 once, not again on a later boot.
const hasSuffix = (raw) => /[KMBT]\s*$/i.test(String(raw ?? "").trim());
// v: parsed number (num()); raw: the cell text, to see whether a suffix was already applied.
const capToDollars = (v, raw) => (Number.isFinite(v) && v > 0 && !hasSuffix(raw) ? v * 1e6 : v);
const millionsToUnits = (v, raw) => (Number.isFinite(v) && v !== 0 && !hasSuffix(raw) ? v * 1e6 : v);
const volToShares = (v, raw) => (Number.isFinite(v) && v > 0 && !hasSuffix(raw) ? v * 1e3 : v);

// Which field each column is. By header name first; a header we don't know (or "Dividend") falls back to the column
// number we asked for, but only when the export has exactly the columns we asked for (plus "No.").
function fieldNames(head, ids = null) {
  const lead = headerKey(head[0]) === "no" && !(ids && ids[0] === 0) ? 1 : 0;
  const byPos = ids && head.length - lead === ids.length;
  return head.map((h, i) => {
    const k = headerKey(h);
    const fromNumber = byPos && i >= lead ? COLUMN_IDS[ids[i - lead]] || null : null;
    if (BY_NUMBER_ONLY.has(k)) return fromNumber || (ids ? null : "dividendYield");
    return BY_KEY[k] || fromNumber;
  });
}

// ids: the column numbers asked for (c=), in order, when known.
function normalize(csv, asOf = new Date().toISOString(), ids = null) {
  const [head, ...body] = parseCsv(csv);
  if (!head) return [];
  const names = fieldNames(head, ids);
  if (!names.includes("symbol")) throw new Error("Finviz export has no Ticker column (format changed?)");
  const at = (n) => names.indexOf(n);
  return body.map((cells) => {
    const row = {};
    names.forEach((n, i) => { if (n) row[n] = TEXT.has(n) ? ((cells[i] || "").trim().replace(/^-$/, "") || null) : num(cells[i]); });
    if ("marketCap" in row) row.marketCap = capToDollars(row.marketCap, cells[at("marketCap")]);
    if ("avgVolume" in row) row.avgVolume = volToShares(row.avgVolume, cells[at("avgVolume")]);
    for (const k of MILLIONS) if (k in row) row[k] = millionsToUnits(row[k], cells[at(k)]);
    return tag(row, { source: "finviz", as_of: asOf, license: "internal" });
  }).filter((r) => r.symbol);
}

// Our filter object -> Finviz filter codes (f=). Unknown keys are ignored on purpose; `raw` passes codes through.
const CAP = { mega: "cap_mega", large: "cap_large", mid: "cap_mid", small: "cap_small", micro: "cap_micro" };
const SECTORS = { technology: "sec_technology", healthcare: "sec_healthcare", financial: "sec_financial", energy: "sec_energy", utilities: "sec_utilities", industrials: "sec_industrials", "consumer cyclical": "sec_consumercyclical", "consumer defensive": "sec_consumerdefensive", "basic materials": "sec_basicmaterials", "real estate": "sec_realestate", "communication services": "sec_communicationservices" };
const bucket = (v, steps, prefix) => { const s = steps.find((x) => v <= x); return s ? `${prefix}${s}` : null; };
function buildFilters(f = {}) {
  const out = [];
  if (f.marketCap && CAP[f.marketCap]) out.push(CAP[f.marketCap]);
  if (f.sector && SECTORS[String(f.sector).toLowerCase()]) out.push(SECTORS[String(f.sector).toLowerCase()]);
  if (f.peMax != null) { const c = bucket(Number(f.peMax), [5, 10, 15, 20, 25, 30, 35, 40, 45, 50], "fa_pe_u"); if (c) out.push(c); }
  if (f.dividendYieldMin != null) { const c = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].find((x) => x >= Number(f.dividendYieldMin)); if (c) out.push(`fa_div_o${c}`); }
  if (f.avgVolumeMin != null) { const c = [50, 100, 200, 300, 400, 500, 750, 1000].find((x) => x >= Number(f.avgVolumeMin) / 1000); if (c) out.push(`sh_avgvol_o${c}`); }
  if (f.priceMin != null) { const c = [1, 2, 3, 4, 5, 7, 10, 15, 20, 30, 40, 50, 100].find((x) => x >= Number(f.priceMin)); if (c) out.push(`sh_price_o${c}`); }
  if (f.exchange && /^(nyse|nasd|amex)$/i.test(f.exchange)) out.push(`exch_${String(f.exchange).toLowerCase()}`);
  for (const code of [].concat(f.raw || [])) if (/^[a-z0-9_]+$/i.test(code)) out.push(code);
  return out;
}

// view 152 = the "custom" screener table; c= picks columns by Finviz column number (COLUMN_IDS). Finviz's redesigned
// screener (Oct 2026) only lays out a few dozen columns at a time, so a wide pull is asked for in slices of at most
// SLICE columns (each slice carries the Ticker) and the slices are joined by ticker. A slice that fails loses only
// its own fields; the first slice (the descriptive columns) must succeed.
const ALL_COLUMN_IDS = Object.keys(COLUMN_IDS).map(Number);
const DEFAULT_COLUMNS = ALL_COLUMN_IDS.join(",");
const SLICE = 28;
async function screen({ filters = {}, order = "-marketcap", limit = 100, columns = DEFAULT_COLUMNS } = {}, opts) {
  const f = buildFilters(filters).join(",");
  const ids = String(columns).split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0 && n !== 1);
  const slices = [];
  for (let i = 0; i < ids.length; i += SLICE) slices.push([1, ...ids.slice(i, i + SLICE)]);
  if (!slices.length) slices.push([1]);
  const asOf = new Date().toISOString();
  let rows = null;
  const bySymbol = new Map();
  for (const [n, slice] of slices.entries()) {
    let part;
    try { part = normalize(await fetchText({ v: "152", f, o: order, c: slice.join(",") }, opts), asOf, slice); }
    catch (e) { if (n === 0) throw e; console.error(`[finviz] column slice ${n + 1} of ${slices.length} failed:`, e.message); continue; }
    if (!rows) { rows = part; for (const r of rows) bySymbol.set(r.symbol, r); continue; }
    for (const r of part) { const base = bySymbol.get(r.symbol); if (base) for (const [k, v] of Object.entries(r)) if (base[k] == null && v != null) base[k] = v; }
  }
  rows = rows || [];
  // The whole-market pull also asks which rows are operating companies ("Stocks only (ex-Funds)"), so the screener
  // can leave ETFs, closed-end funds, trusts and SPAC units out by default.
  if (!f) {
    const stocks = await stockSymbols(opts).catch((e) => { console.error("[finviz] stocks-only list failed:", e.message); return null; });
    for (const r of rows) r.assetType = assetTypeOf(r, stocks);
  }
  return rows.slice(0, limit);
}

// The tickers Finviz counts as stocks (not funds). null when the call fails.
async function stockSymbols(opts) {
  const [head, ...body] = parseCsv(await fetchText({ v: "152", f: "ind_stocksonly", c: "1" }, opts));
  const i = (head || []).findIndex((h) => headerKey(h) === "ticker");
  if (i < 0) throw new Error("no Ticker column");
  return new Set(body.map((c) => (c[i] || "").trim()).filter(Boolean));
}
// "Stock", "ETF" or "Fund or other" (closed-end funds, trusts, units, warrants). Without the list, only ETFs are told apart.
function assetTypeOf(r, stocks) {
  if (/exchange traded fund/i.test(r.industry || "")) return "ETF";
  if (!stocks || !stocks.size) return "Stock";
  return stocks.has(r.symbol) ? "Stock" : "Fund or other";
}

// ---- Other exports (header-driven like the screener; each fails soft so a format change never breaks a page) ----
const byName = (head) => Object.fromEntries(head.map((h, i) => [h.trim().toLowerCase(), i]));
const cell = (cells, idx, ...names) => { for (const n of names) if (idx[n] != null) return (cells[idx[n]] ?? "").trim(); return ""; };

// Daily prices for one stock: Date, Open, High, Low, Close, Volume. Oldest first.
async function quoteHistory(symbol, opts = {}) {
  const [head, ...body] = parseCsv(await fetchText({ t: String(symbol).toUpperCase(), p: "d" }, { ...opts, path: "quote_export.ashx" }));
  if (!head) return [];
  const i = byName(head);
  if (i.date == null || i.close == null) throw new Error("Finviz quote export has no Date or Close column (format changed?)");
  return body.map((c) => ({ day: dayOf(cell(c, i, "date")), open: num(cell(c, i, "open")), high: num(cell(c, i, "high")), low: num(cell(c, i, "low")), close: num(cell(c, i, "close")), volume: num(cell(c, i, "volume")) }))
    .filter((r) => r.day && r.close != null).sort((a, b) => (a.day < b.day ? -1 : 1));
}

// "2026-12-04", "12/04/2026" or "Dec-04-26" -> "2026-12-04"; null when unreadable.
function dayOf(v) {
  const t = String(v || "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  const d = Date.parse(/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(t) ? `${t} UTC` : t.replace(/-/g, " ") + " UTC");
  return Number.isFinite(d) ? new Date(d).toISOString().slice(0, 10) : null;
}

// Headlines: Title, Source, Date, Url, Category. view 1 = market news, 2 = blogs, 3 = stock news (pass `symbol`).
async function news({ view = 1, symbol = null, limit = 30 } = {}, opts = {}) {
  const [head, ...body] = parseCsv(await fetchText({ v: String(view), ...(symbol ? { t: String(symbol).toUpperCase() } : {}) }, { ...opts, path: "news_export.ashx" }));
  if (!head) return [];
  const i = byName(head);
  if (i.title == null) throw new Error("Finviz news export has no Title column (format changed?)");
  return body.map((c) => ({ title: cell(c, i, "title"), source: cell(c, i, "source") || null, date: cell(c, i, "date") || null, url: cell(c, i, "url", "link") || null, category: cell(c, i, "category") || null }))
    .filter((r) => r.title).slice(0, limit);
}

// Insider trades: Ticker, Owner, Relationship, Date, Transaction, Cost, #Shares, Value ($), #Shares Total, SEC Form 4.
async function insiders({ symbol = null, limit = 30 } = {}, opts = {}) {
  const [head, ...body] = parseCsv(await fetchText({ ...(symbol ? { t: String(symbol).toUpperCase() } : {}), o: "-transactiondate" }, { ...opts, path: "insider_export.ashx" }));
  if (!head) return [];
  const i = byName(head);
  if (i.ticker == null || i.owner == null) throw new Error("Finviz insider export has no Ticker or Owner column (format changed?)");
  return body.map((c) => ({
    symbol: cell(c, i, "ticker"), owner: cell(c, i, "owner"), relationship: cell(c, i, "relationship") || null, day: dayOf(cell(c, i, "date")),
    transaction: cell(c, i, "transaction") || null, price: num(cell(c, i, "cost")), shares: num(cell(c, i, "#shares")), valueUsd: num(cell(c, i, "value ($)", "value")), url: cell(c, i, "sec form 4") || null,
  })).filter((r) => r.symbol && r.owner).slice(0, limit);
}

// One call to each export so an admin can see the real headers and whether our parsers accept them.
async function probe(opts = {}) {
  const out = {};
  const one = async (name, file, params, parse) => {
    try {
      const head = parseCsv(await fetchText(params, { ...opts, path: file }))[0] || [];
      let rows = null, error = null;
      try { rows = (await parse()).length; } catch (e) { error = e.message; }
      out[name] = { ok: !error, headers: head.slice(0, 20), rows, error };
    } catch (e) { out[name] = { ok: false, headers: [], rows: null, error: String(e.message).slice(0, 200) }; }
  };
  await one("screen", "export.ashx", { v: "152", f: "cap_mega", c: DEFAULT_COLUMNS }, () => screen({ filters: { marketCap: "mega" }, limit: 50 }, opts));
  if (out.screen?.ok) {   // every slice's headers, the ones the screener doesn't read, and AAPL's raw cells to check units
    const ids = DEFAULT_COLUMNS.split(",").map(Number).filter((n) => n !== 1);
    const headers = [], unmapped = [], slices = [], sample = {};
    for (let i = 0; i < ids.length; i += SLICE) {
      const asked = [1, ...ids.slice(i, i + SLICE)];
      try {
        const [head, ...body] = parseCsv(await fetchText({ v: "152", f: "cap_mega", c: asked.join(",") }, opts));
        const names = fieldNames(head || [], asked);
        slices.push({ asked: asked.length, got: (head || []).filter((h) => headerKey(h) !== "no").length });
        (head || []).forEach((h, j) => { if (headerKey(h) === "no") return; headers.push(h); if (!BY_KEY[headerKey(h)]) unmapped.push(names[j] ? `${h} (read by position as ${names[j]})` : h); });
        const aapl = body.find((c) => c.includes("AAPL")) || body[0] || [];
        (head || []).forEach((h, j) => { if (headerKey(h) !== "no" && headerKey(h) !== "ticker") sample[h] = aapl[j]; });
      } catch (e) { slices.push({ asked: asked.length, got: 0, error: String(e.message).slice(0, 120) }); }
    }
    Object.assign(out.screen, { headers, unmapped, slices, sample });
  }
  await one("quote", "quote_export.ashx", { t: "AAPL", p: "d" }, () => quoteHistory("AAPL", opts));
  await one("news", "news_export.ashx", { v: "1" }, () => news({}, opts));
  await one("insider", "insider_export.ashx", { o: "-transactiondate" }, () => insiders({}, opts));
  return out;
}

module.exports = {
  COLUMN_IDS, assetTypeOf, stockSymbols, capToDollars, volToShares, probe, configured, token, keyProblem, TOKEN_VAR, fetchText, quoteHistory, news, insiders, dayOf, parseCsv, normalize, buildFilters, screen, num, COLUMNS, _resetThrottle: () => { nextSlotAt = 0; } };
