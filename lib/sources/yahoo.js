const { cached, getCached, setCached } = require("../cache");
const { marketDate } = require("../metrics");
const { fetchTimeout, safeUrl } = require("../fetchTimeout");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

async function fetchJson(url, extraHeaders = {}) {
  const res = await fetchTimeout(url, { headers: { "User-Agent": UA, Accept: "application/json", ...extraHeaders } });
  if (!res.ok) throw new Error(`Yahoo request failed: ${res.status} ${safeUrl(url)}`); // no query string: it holds the crumb
  return res.json();
}

// Yahoo's quoteSummary endpoint requires a session cookie + "crumb" token (undocumented,
// matches the handshake the yfinance Python library uses). Cached for an hour so we don't
// renegotiate on every request.
async function getCrumb() {
  const hit = await getCached("yahoo_crumb_session");
  if (hit) return hit;

  const cookieRes = await fetchTimeout("https://fc.yahoo.com", { headers: { "User-Agent": UA }, redirect: "manual" });
  const setCookies = typeof cookieRes.headers.getSetCookie === "function" ? cookieRes.headers.getSetCookie() : [];
  const cookieHeader = setCookies.map((c) => c.split(";")[0]).join("; ");
  if (!cookieHeader) throw new Error("Could not obtain Yahoo session cookie");

  const crumbRes = await fetchTimeout("https://query2.finance.yahoo.com/v1/test/getcrumb", {
    headers: { "User-Agent": UA, Cookie: cookieHeader },
  });
  if (!crumbRes.ok) throw new Error(`Could not obtain Yahoo crumb: ${crumbRes.status}`);
  const crumb = await crumbRes.text();
  if (!crumb || crumb.includes("<html")) throw new Error("Yahoo crumb response was invalid");

  const session = { crumb, cookieHeader };
  await setCached("yahoo_crumb_session", session, 55 * 60, "yahoo_crumb");
  return session;
}

// Long daily histories (Performance, Risk, crowding) only gain one bar a day, and refetching
// 30+ of them every 15 minutes made those pages take 10-40s; live prices come from getQuotes.
const LONG_RANGES = new Set(["6mo", "1y", "2y", "5y", "10y", "ytd", "max"]);

const INTRADAY = new Set(["1m", "2m", "5m", "15m", "30m", "60m", "90m", "1h"]);

async function getChart(symbol, range = "1y", interval = "1d") {
  const ttl = INTRADAY.has(interval) ? 2 * 60 : (interval === "1d" || interval === "1wk" || interval === "1mo") && LONG_RANGES.has(range) ? 6 * 60 * 60 : 15 * 60;
  // v2: bars carry high/low and an epoch `time` (candles, intraday) as well as date/close.
  // v3: bars also carry `adjClose` (split- and dividend-adjusted close; null for intraday), the
  // total-return basis for benchmarks and ETFs (D3, B-07), and dates are New York market dates.
  return cached(`yahoo_chart_v3_${symbol}_${range}_${interval}`, ttl, "yahoo_chart", async () => {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}`;
    const json = await fetchJson(url);
    const result = json?.chart?.result?.[0];
    if (!result) throw new Error("No chart data");
    const timestamps = result.timestamp || [];
    const quote = result.indicators?.quote?.[0] || {};
    const adj = result.indicators?.adjclose?.[0]?.adjclose || [];
    return timestamps.map((t, i) => ({
      date: marketDate(t * 1000),
      time: t,
      close: quote.close?.[i] ?? null,
      adjClose: Number.isFinite(adj[i]) ? adj[i] : null,
      volume: quote.volume?.[i] ?? null,
      open: quote.open?.[i] ?? null,
      high: quote.high?.[i] ?? null,
      low: quote.low?.[i] ?? null,
    })).filter((p) => p.close !== null);
  });
}

// Total-return view of chart bars (D3): `close` becomes the adjusted close (dividends
// reinvested, splits adjusted) and the raw close is kept as `priceClose`. All or nothing: only
// when every bar has an adjusted close, so a gap can't put fake jumps inside a "fixed" series.
// A missing adjClose on the latest bar alone is filled with its close (the latest adjusted close
// equals the close, which also keeps a live quote lined up as the end price). Otherwise the bars
// come back unchanged with basis "raw" so callers can say so. Used for every return, volatility
// and correlation series; price levels and holding values use the plain close.
function totalReturnSeries(bars) {
  const list = bars || [];
  const ok = (b) => Number.isFinite(b.adjClose) && b.adjClose > 0;
  const n = list.length;
  const allOk = n > 0 && list.every((b, i) => ok(b) || (i === n - 1 && n > 1 && Number.isFinite(b.close)));
  if (!allOk) return { bars: list, basis: n ? "raw" : "tr" };
  return { bars: list.map((b) => ({ ...b, close: ok(b) ? b.adjClose : b.close, priceClose: b.close })), basis: "tr" };
}
const totalReturn = (bars) => totalReturnSeries(bars).bars;

async function getQuoteSummary(symbol) {
  const modules = [
    "assetProfile", "summaryDetail", "defaultKeyStatistics", "financialData", "earnings", "recommendationTrend", "price",
    // Street view: estimates & revisions, next earnings date, beat/miss history, rating changes, ownership.
    "earningsTrend", "calendarEvents", "earningsHistory", "upgradeDowngradeHistory", "institutionOwnership", "majorHoldersBreakdown",
  ].join(",");
  return cached(`yahoo_quotesummary_v2_${symbol}`, 6 * 60 * 60, "yahoo_quotesummary", async () => {
    const { crumb, cookieHeader } = await getCrumb();
    const url = `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=${modules}&crumb=${encodeURIComponent(crumb)}`;
    const json = await fetchJson(url, { Cookie: cookieHeader });
    const result = json?.quoteSummary?.result?.[0];
    if (!result) throw new Error("No quoteSummary data");
    return result;
  });
}

async function getPeers(symbol) {
  return cached(`yahoo_peers_${symbol}`, 24 * 60 * 60, "yahoo_recommendations", async () => {
    const url = `https://query1.finance.yahoo.com/v6/finance/recommendationsbysymbol/${encodeURIComponent(symbol)}`;
    const json = await fetchJson(url);
    const recs = json?.finance?.result?.[0]?.recommendedSymbols || [];
    return recs.map((r) => r.symbol);
  });
}

// ---- Live quotes ----
// Near-real-time quotes for many symbols in one call. Cached in memory (not the database) so
// intraday refreshes don't turn into database writes: 60 seconds while US markets are trading
// or in extended hours, 10 minutes when they're closed.
const quoteCache = new Map(); // symbol -> { at, ttl, quote }
const LIVE_STATES = new Set(["REGULAR", "PRE", "POST"]);

async function getQuotes(symbols) {
  const wanted = [...new Set(symbols.map((s) => String(s).toUpperCase()).filter(Boolean))];
  const now = Date.now();
  const out = {};
  const missing = [];
  for (const sym of wanted) {
    const hit = quoteCache.get(sym);
    if (hit && now - hit.at < hit.ttl) out[sym] = hit.quote;
    else missing.push(sym);
  }
  for (let i = 0; i < missing.length; i += 50) {
    const chunk = missing.slice(i, i + 50);
    const { crumb, cookieHeader } = await getCrumb();
    const url = `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${chunk.map(encodeURIComponent).join(",")}&crumb=${encodeURIComponent(crumb)}`;
    const json = await fetchJson(url, { Cookie: cookieHeader });
    for (const q of json?.quoteResponse?.result || []) {
      if (typeof q.regularMarketPrice !== "number") continue;
      const quote = {
        symbol: q.symbol,
        price: q.regularMarketPrice,
        change: q.regularMarketChange ?? null,
        changePct: q.regularMarketChangePercent ?? null,
        previousClose: q.regularMarketPreviousClose ?? null,
        time: q.regularMarketTime ? new Date(q.regularMarketTime * 1000).toISOString() : null,
        marketState: q.marketState || null,
        bid: q.bid ?? null,
        ask: q.ask ?? null,
        avgDailyVolume: q.averageDailyVolume3Month ?? null,
        regularMarketVolume: q.regularMarketVolume ?? null,
        // Extended-hours price when trading before/after the regular session.
        extPrice: q.marketState === "PRE" ? q.preMarketPrice ?? null : q.marketState === "POST" ? q.postMarketPrice ?? null : null,
        name: q.longName || q.shortName || null,
        marketCap: q.marketCap ?? null,
      };
      quoteCache.set(q.symbol, { at: now, ttl: LIVE_STATES.has(quote.marketState) ? 60 * 1000 : 10 * 60 * 1000, quote });
      out[q.symbol] = quote;
    }
  }
  return out;
}

// S&P 500 sector weights from SPY's holdings breakdown, for allocation-vs-benchmark views.
async function getBenchmarkSectorWeights(etf = "SPY") {
  return cached(`yahoo_sector_weights_${etf}`, 7 * 24 * 60 * 60, "yahoo_quotesummary", async () => {
    const { crumb, cookieHeader } = await getCrumb();
    const url = `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(etf)}?modules=topHoldings&crumb=${encodeURIComponent(crumb)}`;
    const json = await fetchJson(url, { Cookie: cookieHeader });
    const rows = json?.quoteSummary?.result?.[0]?.topHoldings?.sectorWeightings || [];
    const out = {};
    for (const row of rows) for (const [k, v] of Object.entries(row)) out[k] = v.raw;
    return out;
  });
}

// Just the sector/industry for a ticker (long-lived cache; used for allocation views).
async function getSector(symbol) {
  return cached(`yahoo_sector_${symbol}`, 30 * 24 * 60 * 60, "yahoo_quotesummary", async () => {
    const qs = await getQuoteSummary(symbol);
    return {
      sector: qs.assetProfile?.sector || (qs.price?.quoteType === "ETF" ? "ETF / Fund" : ""),
      industry: qs.assetProfile?.industry || "",
      name: qs.price?.longName || qs.price?.shortName || "",
    };
  });
}

// Options chain for the nearest expiration, or a specific one via `date` (epoch seconds, as
// returned in `expirationDates`).
async function getOptionsChain(symbol, date = null) {
  return cached(`yahoo_options_${symbol}_${date || "nearest"}`, 15 * 60, "yahoo_options", async () => {
    const { crumb, cookieHeader } = await getCrumb();
    const url = `https://query2.finance.yahoo.com/v7/finance/options/${encodeURIComponent(symbol)}${date ? `?date=${date}&` : "?"}crumb=${encodeURIComponent(crumb)}`;
    const json = await fetchJson(url, { Cookie: cookieHeader });
    const result = json?.optionChain?.result?.[0];
    if (!result) throw new Error("No options data");
    const opt = result.options?.[0] || {};
    const map = (rows) => (rows || []).map((o) => ({
      strike: o.strike, openInterest: o.openInterest || 0, volume: o.volume || 0,
      impliedVolatility: o.impliedVolatility ?? null, bid: o.bid ?? null, ask: o.ask ?? null,
    }));
    return {
      symbol, spot: result.quote?.regularMarketPrice ?? null,
      expirationDates: result.expirationDates || [],
      expiration: opt.expirationDate || date || null,
      calls: map(opt.calls), puts: map(opt.puts),
    };
  });
}

// Past dividend payments per share by ex-dividend date (ETF distributions included), from
// Yahoo's chart events. Oldest first: [{ exDate, amount }].
async function getDividendEvents(symbol) {
  return cached(`yahoo_dividends_${symbol}`, 12 * 60 * 60, "yahoo_chart", async () => {
    const json = await fetchJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=2y&interval=1mo&events=div`);
    const divs = json?.chart?.result?.[0]?.events?.dividends || {};
    return Object.values(divs)
      .filter((d) => Number.isFinite(d.amount) && d.amount > 0 && d.date)
      .map((d) => ({ exDate: new Date(d.date * 1000).toISOString().slice(0, 10), amount: d.amount }))
      .sort((a, b) => a.exDate.localeCompare(b.exDate));
  });
}

// Dividends and stock splits over the last 2 years (paper trading applies both to portfolios).
async function getCorporateActions(symbol) {
  return cached(`yahoo_actions_${symbol}`, 12 * 60 * 60, "yahoo_chart", async () => {
    const json = await fetchJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=2y&interval=1mo&events=div,split`);
    const ev = json?.chart?.result?.[0]?.events || {};
    const day = (t) => new Date(t * 1000).toISOString().slice(0, 10);
    return {
      dividends: Object.values(ev.dividends || {}).filter((d) => Number.isFinite(d.amount) && d.amount > 0 && d.date)
        .map((d) => ({ exDate: day(d.date), amount: d.amount })).sort((a, b) => a.exDate.localeCompare(b.exDate)),
      splits: Object.values(ev.splits || {}).filter((x) => x.numerator > 0 && x.denominator > 0 && x.date)
        .map((x) => ({ date: day(x.date), ratio: x.numerator / x.denominator })).sort((a, b) => a.date.localeCompare(b.date)),
    };
  });
}

// Whole-market movers from Yahoo's predefined screeners ("day_gainers", "day_losers",
// "most_actives"). Unofficial endpoint; callers treat a failure as "no movers today".
async function getMovers(scrId, count = 10) {
  if (!["day_gainers", "day_losers", "most_actives"].includes(scrId)) throw new Error(`Unknown screener ${scrId}`);
  return cached(`yahoo_movers_${scrId}_${count}`, 10 * 60, "yahoo_movers", async () => {
    const json = await fetchJson(`https://query1.finance.yahoo.com/v1/finance/screener/predefined/saved?scrIds=${scrId}&count=${count}`);
    return (json?.finance?.result?.[0]?.quotes || []).map((q) => ({
      symbol: q.symbol,
      name: q.shortName || q.longName || null,
      price: q.regularMarketPrice ?? null,
      changePct: q.regularMarketChangePercent ?? null,
      volume: q.regularMarketVolume ?? null,
    })).filter((q) => q.symbol);
  });
}

// Symbol lookup by name or ticker (no crumb needed). Cached a day per query.
async function search(q) {
  const key = String(q || "").trim().toLowerCase().slice(0, 60);
  if (!key) return [];
  return cached(`yahoo_search_${key}`, 24 * 60 * 60, "yahoo_search", async () => {
    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(key)}&quotesCount=10&newsCount=0&listsCount=0`;
    const json = await fetchJson(url);
    return (json?.quotes || [])
      .filter((x) => x.symbol && x.isYahooFinance !== false)
      .map((x, i) => ({ symbol: x.symbol, name: x.longname || x.shortname || null, exchange: x.exchange || null, exchDisp: x.exchDisp || null, type: x.quoteType || null, rank: i }));
  });
}

module.exports = { search, getDividendEvents, getCorporateActions, getMovers, getChart, totalReturn, totalReturnSeries, getQuoteSummary, getPeers, getBenchmarkSectorWeights, getSector, getQuotes, getOptionsChain };
