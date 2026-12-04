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

async function fetchText(params, { fetchImpl = fetch, retries = 2 } = {}) {
  const token_ = token();
  if (!token_) throw Object.assign(new Error(keyProblem()), { code: "NO_KEY" });
  const url = new URL(process.env.FINVIZ_EXPORT_URL || "https://elite.finviz.com/export.ashx");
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

module.exports = { configured, token, keyProblem, TOKEN_VAR, fetchText, parseCsv, normalize, buildFilters, screen, num, COLUMNS, _resetThrottle: () => { stamps.length = 0; } };
