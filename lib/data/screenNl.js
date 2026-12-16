// Plain-English screener: "profitable small-cap banks yielding over 3%" -> registry filters (lib/data/fields.js).
// The model only translates words into { field, op, values }; this file validates every filter against the registry
// and the stored sector/industry/country names, and the screen itself runs in code (lib/data/screen.js). The model
// never sees prices or company data, so it can't make any up. One cheap-tier call per new query, cached for a day.
const { FIELDS, SIZES, HOUSE_TERMS, field } = require("./fields");
const { parseFilters, fromParam, toParam, fieldInfo } = require("./screen");

const FILTERABLE = FIELDS.filter((f) => f.type === "number" || f.type === "enum");
const OPS = ["min", "max", "between", "in", "notIn"];

// Strict JSON schema: every property required, values as strings so one shape fits numbers and names.
const SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["isScreen", "filters", "sort", "assumptions", "unmapped"],
  properties: {
    isScreen: { type: "boolean", description: "false when the text is a question or request that is not a stock screen" },
    filters: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["field", "op", "values"],
        properties: {
          field: { type: "string", enum: FILTERABLE.map((f) => f.key) },
          op: { type: "string", enum: OPS },
          values: { type: "array", items: { type: "string" }, description: "min/max: one number; between: [low, high] with \"\" for an open end; in/notIn: names" },
        },
      },
    },
    sort: {
      type: "object", additionalProperties: false, required: ["field", "dir"],
      properties: { field: { type: "string", description: "a field key, or \"\" for the default (largest market cap first)" }, dir: { type: "string", enum: ["asc", "desc"] } },
    },
    assumptions: { type: "array", items: { type: "string" }, description: "each vague word you turned into a rule, e.g. \"small-cap = $300M to $2B\"" },
    unmapped: { type: "array", items: { type: "string" }, description: "parts of the request no field can express, each with the closest field if any" },
  },
};

const unitWord = { usd: "US dollars, plain number (2 billion = 2000000000)", price: "dollars per share", pct: "percent points (3% = 3)", x: "a multiple", num: "a number", score: "1 strong buy to 5 strong sell", rank: "0 cheapest to 100 most expensive in its sector" };

function systemPrompt(values) {
  const fields = FILTERABLE.map((f) => `- ${f.key}: ${f.label}${f.type === "enum" ? " (names)" : ` (${unitWord[f.unit] || f.unit})`}${f.help ? ` — ${f.help}` : ""}`).join("\n");
  const names = ["sector", "industry", "country"].map((k) => `${k}: ${(values[k] || []).map((v) => v.value).join("; ")}`).join("\n");
  const house = HOUSE_TERMS.map((t) => `- "${t.term}" means ${t.means}`).join("\n");
  return `You turn a stock-screen request into filters over the fields below. You never name stocks, give opinions or invent data.

Fields:
${fields}

Allowed names (use these exact spellings for in/notIn):
${names}

House definitions (use them for these words and list each one you used in assumptions):
${house}

Rules:
- ops: min (at least), max (at most), between [low, high] (use "" for an open end), in / notIn (names from the lists above).
- Banks, REITs, semiconductors and similar words are industries; pick every matching industry name.
- Numbers go in the field's unit. "over $10B" for marketCap is "10000000000"; "yield over 3%" is "3".
- If the current screen is given and the request refines it ("now only", "also", "remove", "instead"), return the whole updated list of filters. If it is a new screen, ignore the current one.
- Anything no field can express goes in unmapped with the closest field you'd suggest, e.g. "AI exposure: no data; closest is industry Semiconductors". Never force a wrong field.
- isScreen is false for questions like "should we buy NVDA?" or "what is a P/E?"; return no filters then.
- sort: the field the request ranks by ("cheapest" = pe asc, "biggest" = marketCap desc, "highest yield" = dividendYield desc); "" when none.`;
}

// Turns the model's strings into registry filters. Bad pieces go to `dropped` with a reason, never into the screen.
function fromModel(out, values) {
  const amount = (s) => {
    const m = /^\s*(-?\d*\.?\d+)\s*([kmbt]?)\s*%?\s*$/i.exec(String(s ?? "").replace(/[$,]/g, ""));
    return m ? Number(m[1]) * ({ k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[m[2].toLowerCase()] || 1) : null;
  };
  const raw = [], dropped = [];
  for (const f of out.filters || []) {
    const def = field(f.field);
    if (!def) { dropped.push(`Unknown field ${f.field}.`); continue; }
    if (def.type === "enum") {
      const known = new Map((values[def.key] || []).map((v) => [v.value.toLowerCase(), v.value]));
      const hit = (f.values || []).map((v) => known.get(String(v).trim().toLowerCase())).filter(Boolean);
      const miss = (f.values || []).filter((v) => !known.has(String(v).trim().toLowerCase()));
      if (miss.length) dropped.push(`No ${def.label.toLowerCase()} called ${miss.map((m) => `"${m}"`).join(", ")}.`);
      if (hit.length) raw.push({ field: def.key, op: f.op === "notIn" ? "notIn" : "in", value: hit });
      continue;
    }
    if (f.op === "between") raw.push({ field: def.key, op: "between", value: [amount(f.values?.[0]), amount(f.values?.[1])] });
    else raw.push({ field: def.key, op: f.op, value: amount(f.values?.[0]) });
  }
  const { filters, errors } = parseFilters(raw);
  const sortDef = field(out.sort?.field);
  const sort = sortDef && sortDef.type === "number" ? `${out.sort.dir === "asc" ? "" : "-"}${sortDef.key}` : null;
  return { filters, sort, dropped: [...dropped, ...errors] };
}

// ---- Cache and per-member limit (in memory: a restart only costs a few repeat calls) ----
const CACHE_MS = 24 * 3600 * 1000, CACHE_MAX = 500, DAILY_LIMIT = 40;
const cache = new Map();
const uses = new Map();   // memberId -> { day, n }
const dayKey = () => new Date().toISOString().slice(0, 10);
function underLimit(memberId) {
  const u = uses.get(memberId);
  return !u || u.day !== dayKey() || u.n < DAILY_LIMIT;
}
function countUse(memberId) {
  const u = uses.get(memberId);
  uses.set(memberId, !u || u.day !== dayKey() ? { day: dayKey(), n: 1 } : { day: u.day, n: u.n + 1 });
}


// No model (AI paused or out of credits): the same house words, read by plain keyword rules. Only what is spelled out is
// used, so it does less than the model; the note says so.
const KEYWORDS = [
  [/\b(cheap|undervalued|value)\b/, 0], [/\bexpensive\b/, 1], [/\bprofitable\b/, 2], [/\bquality\b/, 3], [/\b(growth|growing)\b/, 4],
  [/\b(dividend payers?|income)\b/, 5], [/\b(heavily shorted|high short interest)\b/, 6], [/\bnear (52.week )?highs?\b/, 7], [/\b(beaten.down|near (52.week )?lows?)\b/, 8], [/\bliquid\b/, 10],
];
const NUM = "(-?\\d*\\.?\\d+)\\s*([kmbt]?)";
const mult = (u) => ({ k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[String(u || "").toLowerCase()] || 1);
function keywordTranslate(text, values = {}) {
  const q = ` ${String(text || "").toLowerCase().replace(/[$,]/g, "")} `;
  const raw = [], assumptions = [];
  for (const [re, i] of KEYWORDS) if (re.test(q)) { const t = HOUSE_TERMS[i]; raw.push(...t.filters.map((f) => ({ ...f }))); assumptions.push(`${t.term.split(" / ")[0]} = ${t.means}`); }
  for (const k of ["mega", "large", "mid", "small", "micro", "nano"]) {
    if (new RegExp(`\\b${k}[ -]?caps?\\b`).test(q)) { raw.push({ field: "marketCap", op: "between", value: SIZES[k] }); assumptions.push(`${k}-cap = market cap ${SIZES[k][0] == null ? "under" : "from"} $${((SIZES[k][0] ?? SIZES[k][1]) / 1e6).toLocaleString("en-US")}M${SIZES[k][0] != null && SIZES[k][1] != null ? ` to $${(SIZES[k][1] / 1e6).toLocaleString("en-US")}M` : SIZES[k][0] != null ? " and up" : ""}`); }
  }
  const under = "(?:under|below|less than|at most|<=?)", over = "(?:over|above|more than|at least|>=?)";
  let m;
  if ((m = new RegExp(`\\b(?:p/e|pe)\\s*${under}\\s*${NUM}`).exec(q))) raw.push({ field: "pe", op: "max", value: Number(m[1]) * mult(m[2]) });
  if ((m = new RegExp(`\\b(?:p/e|pe)\\s*${over}\\s*${NUM}`).exec(q))) raw.push({ field: "pe", op: "min", value: Number(m[1]) * mult(m[2]) });
  if ((m = new RegExp(`\\byield(?:ing)?\\s*${over}\\s*${NUM}`).exec(q))) raw.push({ field: "dividendYield", op: "min", value: Number(m[1]) });
  if ((m = new RegExp(`\\b(?:market cap|mcap)\\s*${over}\\s*${NUM}`).exec(q))) raw.push({ field: "marketCap", op: "min", value: Number(m[1]) * mult(m[2]) });
  if ((m = new RegExp(`\\b(?:market cap|mcap)\\s*${under}\\s*${NUM}`).exec(q))) raw.push({ field: "marketCap", op: "max", value: Number(m[1]) * mult(m[2]) });
  for (const v of values.sector || []) if (q.includes(` ${String(v.value).toLowerCase()} `)) raw.push({ field: "sector", op: "in", value: [v.value] });
  const { filters, errors } = parseFilters(raw);
  return { isScreen: true, filters, sort: null, assumptions, unmapped: errors.slice(0, 10), cached: false, fallback: true,
    note: "AI is paused, so this used simple keyword rules instead. It only understands words like cheap, profitable, dividend, small-cap, \"P/E under 20\" and \"yield over 3\"." };
}

// text: what the member typed. current: the screen's filters now, in URL form ("pe:max:20").
// Returns { isScreen, filters, sort, assumptions, unmapped, cached }. Throws with .status for limits.
async function translate({ text, current = [], memberId = null }, { complete = require("../llm").complete } = {}) {
  const q = String(text || "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (q.length < 3) throw Object.assign(new Error("Type what you're looking for, like \"profitable small-cap banks yielding over 3%\"."), { status: 400 });
  const cur = parseFilters([].concat(current).slice(0, 30).map(fromParam)).filters.map(toParam);
  const key = `${q.toLowerCase()}|${cur.join("&")}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return { ...hit.out, cached: true };
  if (memberId != null && !underLimit(memberId)) throw Object.assign(new Error(`You've used today's ${DAILY_LIMIT} plain-English screens. Chips still work, and the count resets at midnight UTC.`), { status: 429 });
  const { values } = await fieldInfo();
  const user = `${cur.length ? `Current screen: ${cur.join(" ; ")}\n` : ""}Request: ${q}`;
  let res;
  try { res = await complete({ feature: "screen_nl", tier: "cheap", system: systemPrompt(values), user, schema: SCHEMA, schemaName: "screen", maxOutputTokens: 1500, effort: "low" }); }
  catch (err) {
    if (err.code !== "ai_quota") throw err;
    const out = keywordTranslate(q, values);
    if (!out.filters.length) throw err;   // nothing readable: the friendly "AI is paused" message
    return out;
  }
  if (memberId != null) countUse(memberId);
  const json = res.json || {};
  const { filters, sort, dropped } = fromModel(json, values);
  const out = {
    isScreen: json.isScreen !== false,
    filters, sort,
    assumptions: (json.assumptions || []).map(String).slice(0, 10),
    unmapped: [...(json.unmapped || []).map(String), ...dropped].slice(0, 10),
    cached: false,
  };
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { at: Date.now(), out });
  return out;
}

module.exports = { keywordTranslate, translate, fromModel, systemPrompt, SCHEMA, SIZES, _reset: () => { cache.clear(); uses.clear(); } };
