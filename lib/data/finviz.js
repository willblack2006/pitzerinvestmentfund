// Finviz Elite adapter: screener export (CSV). One account-wide limit of 10 requests per rolling 5 seconds;
// a 429 carries Retry-After (and does not count against the limit). The token is FINVIZ_API_TOKEN (Render env).
// URL and auth parameter default to Finviz's documented CSV export and can be overridden without a deploy:
//   FINVIZ_EXPORT_URL (default https://elite.finviz.com/export.ashx), FINVIZ_AUTH_PARAM (default "auth").
// Parsing is by header name, so extra or reordered columns do not break it.
const { tag } = require("./license");

const WINDOW_MS = 5000, MAX_IN_WINDOW = 10;
const stamps = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function throttle() {
  for (;;) {
    const now = Date.now();
    while (stamps.length && now - stamps[0] >= WINDOW_MS) stamps.shift();
    if (stamps.length < MAX_IN_WINDOW) { stamps.push(now); return; }
    await sleep(stamps[0] + WINDOW_MS - now + 5);
  }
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
async function fetchText(params, { fetchImpl = fetch, retries = 2, path: file = "export.ashx" } = {}) {
  const token_ = token();
  if (!token_) throw Object.assign(new Error(keyProblem()), { code: "NO_KEY" });
  const override = { "export.ashx": process.env.FINVIZ_EXPORT_URL, "quote_export.ashx": process.env.FINVIZ_QUOTE_URL, "news_export.ashx": process.env.FINVIZ_NEWS_URL, "insider_export.ashx": process.env.FINVIZ_INSIDER_URL }[file];
  const url = new URL(override || `https://elite.finviz.com/${file}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") url.searchParams.set(k, v);
  url.searchParams.set(process.env.FINVIZ_AUTH_PARAM || "auth", token_);
  for (let attempt = 0; ; attempt++) {
    await throttle();
    const res = await fetchImpl(url.toString(), { headers: { "user-agent": "PIF/1.0" } });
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

const COLUMNS = {   // Finviz header -> our field
  Ticker: "symbol", Company: "name", Sector: "sector", Industry: "industry", Country: "country",
  "Market Cap": "marketCap", "P/E": "pe", "Forward P/E": "forwardPe", PEG: "peg", "P/S": "ps", "P/B": "pb",
  Price: "price", Change: "changePct", Volume: "volume", "Avg Volume": "avgVolume", Beta: "beta",
  "Dividend Yield": "dividendYield", "EPS growth next year": "epsGrowthNextYear", "Sales growth past 5 years": "salesGrowth5y",
  "Return on Equity": "roe", "Debt/Eq": "debtToEquity", "Short Float": "shortFloat", "Target Price": "targetPrice",
  "Analyst Recom": "analystRecom", "Earnings Date": "earningsDate", "Insider Ownership": "insiderOwn", "Institutional Ownership": "instOwn",
};
const TEXT = new Set(["symbol", "name", "sector", "industry", "country", "earningsDate"]);

function normalize(csv, asOf = new Date().toISOString()) {
  const [head, ...body] = parseCsv(csv);
  if (!head) return [];
  const names = head.map((h) => COLUMNS[h.trim()] || null);
  if (!names.includes("symbol")) throw new Error("Finviz export has no Ticker column (format changed?)");
  return body.map((cells) => {
    const row = {};
    names.forEach((n, i) => { if (n) row[n] = TEXT.has(n) ? (cells[i] || "").trim() || null : num(cells[i]); });
    if (row.changePct != null && /%/.test(cells[names.indexOf("changePct")] || "")) { /* already percent units */ }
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

// view 152 = the "custom" screener table; c= picks columns by Finviz column number.
const DEFAULT_COLUMNS = "1,2,3,4,5,6,7,65,66,67,68,69,70,79,80,81,82,83,84,85,86,87,88";
async function screen({ filters = {}, order = "-marketcap", limit = 100, columns = DEFAULT_COLUMNS } = {}, opts) {
  const text = await fetchText({ v: "152", f: buildFilters(filters).join(","), o: order, c: columns }, opts);
  return normalize(text).slice(0, limit);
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
  await one("quote", "quote_export.ashx", { t: "AAPL", p: "d" }, () => quoteHistory("AAPL", opts));
  await one("news", "news_export.ashx", { v: "1" }, () => news({}, opts));
  await one("insider", "insider_export.ashx", { o: "-transactiondate" }, () => insiders({}, opts));
  return out;
}

module.exports = { probe, configured, token, keyProblem, TOKEN_VAR, fetchText, quoteHistory, news, insiders, dayOf, parseCsv, normalize, buildFilters, screen, num, COLUMNS, _resetThrottle: () => { stamps.length = 0; } };
