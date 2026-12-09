// E3 (FD-20, FD-36): field-change alerts on the stored daily history, per member.
// A rule is { symbol, field, op, value, windowDays } on one of the fields screen_history keeps per day:
//   above / below   the latest stored value is at or over / under `value`
//   rise_pct / fall_pct / move_pct   the value changed by at least `value` percent over `windowDays` calendar days
// Alerts fire when the condition BECOMES true (a crossing), once, and re-arm when it turns false again. A rule's
// first check only records where it stands, so a rule saved while already true does not fire at once.
// parseText() (FD-36) is a local, rule-based reader of one sentence: no model call, so it works with AI off.
// Evaluated by the "screen:watch" job in lib/screenWatch.js (job lock, no timer of its own).
const adb = require("./db");
const { sqlNow } = require("./db/time");
const { notify } = require("./notify");

const MAX_PER_MEMBER = 40;
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const TICKER = /^[A-Z0-9.\-]{1,12}$/;
const FIELDS = {
  price: { label: "price", col: "price", unit: "usd" },
  pe: { label: "P/E", col: "pe", unit: "x" },
  marketCap: { label: "market cap", col: "market_cap", unit: "usd" },
  volume: { label: "volume", col: "volume", unit: "num" },
  changePct: { label: "daily change", col: "change_pct", unit: "pct" },
};
const OPS = ["above", "below", "rise_pct", "fall_pct", "move_pct"];
const day = (d) => d.toISOString().slice(0, 10);
const addDays = (iso, n) => day(new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5));
const STALE_DAYS = 6;   // the pull runs on weekdays; older than this and the data is not "now"

const compact = (n) => { const a = Math.abs(n); return a >= 1e12 ? `${+(n / 1e12).toFixed(2)}T` : a >= 1e9 ? `${+(n / 1e9).toFixed(2)}B` : a >= 1e6 ? `${+(n / 1e6).toFixed(2)}M` : a >= 1e4 ? `${+(n / 1e3).toFixed(1)}K` : `${+n.toFixed(2)}`; };
function fmtValue(field, v) {
  const u = FIELDS[field]?.unit;
  return !Number.isFinite(v) ? "n/a" : u === "usd" ? `$${compact(v)}` : u === "pct" ? `${+v.toFixed(2)}%` : u === "x" ? `${+v.toFixed(2)}` : compact(v);
}

// Plain-language form of a rule: "NVDA price rises above $150".
function describeRule(r) {
  const f = FIELDS[r.field]?.label || r.field, w = `${r.windowDays} day${r.windowDays === 1 ? "" : "s"}`;
  if (r.op === "above") return `${r.symbol} ${f} is at or above ${fmtValue(r.field, r.value)}`;
  if (r.op === "below") return `${r.symbol} ${f} is at or below ${fmtValue(r.field, r.value)}`;
  const verb = r.op === "rise_pct" ? "rises" : r.op === "fall_pct" ? "falls" : "moves (up or down)";
  return `${r.symbol} ${f} ${verb} by ${r.value}% or more within ${w}`;
}

function cleanRule(input = {}) {
  const symbol = String(input.symbol || "").toUpperCase().replace(/^\$/, "").replace(/\./g, "-").trim();
  if (!TICKER.test(symbol)) throw bad("Enter a valid ticker.");
  if (!FIELDS[input.field]) throw bad(`Choose a field: ${Object.keys(FIELDS).join(", ")}.`);
  if (!OPS.includes(input.op)) throw bad("Choose above, below, rises, falls or moves.");
  const value = Number(input.value);
  if (!Number.isFinite(value)) throw bad("Enter a number.");
  const pctOp = input.op.endsWith("_pct");
  if (pctOp && !(value > 0 && value <= 1000)) throw bad("A percent move must be above 0 and at most 1000.");
  if (pctOp && input.field === "changePct") throw bad("Daily change is already a percent: use above or below.");
  if (!pctOp && input.field !== "changePct" && !(value > 0)) throw bad(`${FIELDS[input.field].label} thresholds must be above 0.`);
  let windowDays = pctOp ? Math.floor(Number(input.windowDays ?? 7)) : 7;
  if (pctOp && !(windowDays >= 1 && windowDays <= 90)) throw bad("The window is 1 to 90 days.");
  if (!pctOp) windowDays = 7;
  return { symbol, field: input.field, op: input.op, value, windowDays, note: input.note ? String(input.note).slice(0, 200) : null };
}

// ---- Evaluation ----
// rows: one symbol's history, oldest first. Returns { state: 1|0|null, current, base?, changePct?, asOf, reason? }.
function conditionFor(rule, rows, today = day(new Date())) {
  const col = FIELDS[rule.field].col;
  const vals = rows.filter((r) => Number.isFinite(r[col]));
  const last = vals[vals.length - 1];
  if (!last) return { state: null, reason: "No stored values for this field." };
  if (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${last.day}T00:00:00Z`) > STALE_DAYS * 864e5) return { state: null, current: last[col], asOf: last.day, reason: `Last stored value is from ${last.day}.` };
  if (rule.op === "above") return { state: last[col] >= rule.value ? 1 : 0, current: last[col], asOf: last.day };
  if (rule.op === "below") return { state: last[col] <= rule.value ? 1 : 0, current: last[col], asOf: last.day };
  const target = addDays(last.day, -rule.windowDays);
  let base = null;
  for (const r of vals) { if (r.day <= target) base = r; else break; }
  if (base && base.day < addDays(target, -5)) base = null;
  if (!base || !(base[col] > 0) || !(last[col] > 0)) return { state: null, current: last[col], asOf: last.day, reason: `Needs a stored value from ${rule.windowDays} days earlier.` };
  const pct = (last[col] / base[col] - 1) * 100;
  const hit = rule.op === "rise_pct" ? pct >= rule.value : rule.op === "fall_pct" ? pct <= -rule.value : Math.abs(pct) >= rule.value;
  return { state: hit ? 1 : 0, current: last[col], base: base[col], baseDay: base.day, changePct: pct, asOf: last.day };
}

async function historyFor(symbols, today = day(new Date())) {
  const m = new Map();
  if (!symbols.length) return m;
  const rows = await adb.many(`SELECT symbol, day, price, pe, market_cap, volume, change_pct FROM screen_history WHERE symbol IN (${symbols.map(() => "?").join(",")}) AND day >= ? ORDER BY symbol, day`, [...symbols, addDays(today, -130)]);
  for (const r of rows) (m.get(r.symbol) || m.set(r.symbol, []).get(r.symbol)).push(r);
  return m;
}

async function evaluate({ today = day(new Date()) } = {}) {
  const rules = (await adb.many(`SELECT r.id, r.member_id AS memberId, r.symbol, r.field, r.op, r.value, r.window_days AS windowDays, r.last_state AS lastState, r.note
    FROM field_alert_rules r JOIN members m ON m.id = r.member_id WHERE r.active = 1 AND m.active = 1`));
  if (!rules.length) return { checked: 0, fired: 0 };
  const hist = await historyFor([...new Set(rules.map((r) => r.symbol))], today);
  const byMember = new Map();
  let fired = 0;
  for (const r of rules) {
    const c = conditionFor(r, hist.get(r.symbol) || [], today);
    if (c.state === null) continue;
    const crossed = c.state === 1 && r.lastState === 0;   // first check (null) only records
    await adb.run("UPDATE field_alert_rules SET last_state = ?, last_value = ?" + (crossed ? ", last_fired_at = ?" : "") + " WHERE id = ?", crossed ? [c.state, c.current, sqlNow(), r.id] : [c.state, c.current, r.id]);
    if (!crossed) continue;
    fired++;
    const extra = c.changePct != null ? ` (${c.changePct >= 0 ? "+" : "−"}${Math.abs(c.changePct).toFixed(1)}% since ${c.baseDay}, now ${fmtValue(r.field, c.current)})` : ` (now ${fmtValue(r.field, c.current)})`;
    (byMember.get(r.memberId) || byMember.set(r.memberId, []).get(r.memberId)).push({ symbol: r.symbol, line: `${describeRule(r)}${extra} as of ${c.asOf}`, note: r.note });
  }
  for (const [memberId, items] of byMember) {
    await notify([memberId], {
      type: "fieldAlert", title: items.length === 1 ? items[0].line.slice(0, 120) : `${items.length} of your field alerts triggered`,
      body: items.slice(0, 6).map((i) => i.line + (i.note ? ` — ${i.note}` : "")).join("\n"), link: items.length === 1 ? `#/research/${encodeURIComponent(items[0].symbol)}` : "#/screen-watch/alerts",
    });
  }
  return { checked: rules.length, fired };
}

// ---- Storage (always scoped to the member) ----
async function listRules(memberId) {
  const rules = await adb.many("SELECT id, symbol, field, op, value, window_days AS windowDays, active, last_state AS lastState, last_fired_at AS lastFiredAt, note, created_at AS createdAt FROM field_alert_rules WHERE member_id = ? ORDER BY id DESC", [memberId]);
  const hist = await historyFor([...new Set(rules.map((r) => r.symbol))]);
  return rules.map((r) => {
    const c = conditionFor(r, hist.get(r.symbol) || []);
    return { ...r, active: !!r.active, text: describeRule(r), now: { state: c.state, current: c.current ?? null, changePct: c.changePct ?? null, asOf: c.asOf ?? null, reason: c.reason || null } };
  });
}
async function createRule(memberId, input) {
  const rule = cleanRule(input);
  if ((await adb.one("SELECT COUNT(*) AS n FROM field_alert_rules WHERE member_id = ?", [memberId])).n >= MAX_PER_MEMBER) throw bad(`You have ${MAX_PER_MEMBER} field alerts already; delete one first.`);
  const row = await adb.one("INSERT INTO field_alert_rules (member_id, symbol, field, op, value, window_days, note) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id", [memberId, rule.symbol, rule.field, rule.op, rule.value, rule.windowDays, rule.note]);
  const known = await adb.one("SELECT 1 AS x FROM screen_history WHERE symbol = ? LIMIT 1", [rule.symbol]);
  return { id: row.id, ...rule, text: describeRule(rule), warning: known ? null : `${rule.symbol} has no stored history yet, so this alert can't fire until it does.` };
}
async function setActive(memberId, id, active) {
  const r = await adb.run("UPDATE field_alert_rules SET active = ?, last_state = NULL WHERE id = ? AND member_id = ?", [active ? 1 : 0, id, memberId]);
  if (!r.changes) throw Object.assign(new Error("No such alert."), { status: 404 });
}
async function deleteRule(memberId, id) {
  const r = await adb.run("DELETE FROM field_alert_rules WHERE id = ? AND member_id = ?", [id, memberId]);
  if (!r.changes) throw Object.assign(new Error("No such alert."), { status: 404 });
}

// ---- FD-36: one sentence to a rule (local, no AI) ----
const NOT_TICKERS = new Set(["P", "E", "PE", "I", "A", "IF", "OR", "AND", "THE", "MY", "ME", "IS", "IN", "OF", "BY", "TO", "ON", "AT", "IT", "AN", "AS", "BE", "UP", "NO", "OK", "USD", "EPS", "TTM", "WHEN", "TELL", "ALERT", "NOTIFY", "PING"]);
const MULT = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, billion: 1e9, t: 1e12, trillion: 1e12 };
const WINDOWS = { day: 1, week: 7, month: 30, quarter: 90 };

function parseText(text) {
  const raw = String(text || "").replace(/\s+/g, " ").trim().slice(0, 300);
  const problems = [], assumptions = [];
  if (raw.length < 5) return { rule: null, problems: ["Type a sentence like \"tell me when NVDA P/E falls below 30\"."], assumptions, readAs: null };
  // ticker: $AAPL, or a run of capitals that isn't a field word
  const tick = [...raw.matchAll(/\$?\b([A-Z]{1,5}(?:[.-][A-Z])?)\b/g)].map((m) => ({ s: m[1], dollar: m[0].startsWith("$") })).find((t) => t.dollar || !NOT_TICKERS.has(t.s));
  const symbol = tick ? tick.s.replace(".", "-") : null;
  if (!symbol) problems.push("Name a ticker in capitals, like NVDA.");
  let t = raw.toLowerCase().replace(/\$?\b[a-z]{1,5}(?:[.-][a-z])?\b/g, (w, i) => (tick && raw.slice(i, i + w.length) === tick.s ? " " : w));

  // window phrase, removed before reading the number
  let windowDays = null;
  t = t.replace(/\b(?:in|over|within|during)\s+(?:the\s+)?(?:last\s+|past\s+|next\s+)?(a|an|one|\d+)\s*(day|week|month|quarter)s?\b/, (_, n, u) => { windowDays = (/^\d+$/.test(n) ? Number(n) : 1) * WINDOWS[u]; return " "; });
  if (windowDays === null) t = t.replace(/\b(?:a|one|per|each|this)\s+(day|week|month|quarter)\b|\b(daily|weekly|monthly|quarterly)\b(?!\s+(?:change|move))/, (_, u, adv) => { windowDays = WINDOWS[u || { daily: "day", weekly: "week", monthly: "month", quarterly: "quarter" }[adv]]; return " "; });

  let field = null;
  if (/\bp\s*\/\s*e\b|\bpe\b|price[ -]to[ -]earnings|\bpe ratio\b/.test(t)) field = "pe";
  else if (/market\s*cap|\bcap\b/.test(t)) field = "marketCap";
  else if (/\bvolume\b/.test(t)) field = "volume";
  else if (/(daily|day'?s?|today'?s?)\s+(change|move)|change today|moves? today|up today|down today/.test(t)) field = "changePct";
  else if (/\bprice\b|\bshares?\b|\bstock\b|\btrad(?:es|ing)\b|\bcloses?\b/.test(t)) field = "price";

  const pctMatch = /(-?\d+(?:\.\d+)?)\s*(?:%|percent|pct)/.exec(t);
  const numMatch = /(-?\d+(?:,\d{3})*(?:\.\d+)?)\s*(k|m|b|t|thousand|million|billion|trillion)?\b/.exec(t.replace(/(-?\d+(?:\.\d+)?)\s*(?:%|percent|pct)/, " "));
  const above = /\b(above|over|exceeds?|exceeding|greater than|more than|higher than|at least|crosses? above|rises? to|reaches?|hits?|tops?)\b|>/.test(t);
  const below = /\b(below|under|less than|lower than|at most|crosses? below|falls? to|drops? to)\b|</.test(t);
  const up = /\b(rises?|gains?|jumps?|climbs?|surges?|increases?|rallies|rally|up)\b/.test(t);
  const down = /\b(falls?|drops?|declines?|loses?|slides?|plunges?|sinks?|decreases?|cuts?|down)\b/.test(t);
  const moves = /\b(moves?|changes?|swings?|shifts?|jumps? or falls?)\b/.test(t);

  let op = null, value = null;
  const pctMode = pctMatch && field !== "changePct" && !(above || below) || (pctMatch && field !== "changePct" && (up || down || moves) && !/\b(above|below|under|over)\b/.test(t));
  if (pctMode) {
    value = Math.abs(Number(pctMatch[1]));
    op = up && down ? "move_pct" : up ? "rise_pct" : down ? "fall_pct" : "move_pct";
    if (!(up || down || moves)) assumptions.push("No direction given, so either direction counts.");
    if (!field) { field = "price"; assumptions.push("No field named, so this uses price."); }
    if (windowDays === null) { windowDays = 7; assumptions.push("No time window given, so it uses 7 days."); }
  } else {
    if (pctMatch && field === "changePct") value = Number(pctMatch[1]);
    else if (numMatch) value = Number(numMatch[1].replace(/,/g, "")) * (MULT[numMatch[2]] || 1);
    if (above && !below) op = "above"; else if (below && !above) op = "below";
    else if (field === "changePct" && up !== down) op = up ? "above" : "below";
    if (!op) problems.push("Say whether it should go above or below a number, or move by a percent.");
    if (!field) problems.push("Say which field: price, P/E, market cap, volume or daily change.");
    if (value === null) problems.push("Give the number to compare with.");
    if (field === "changePct" && op === "below" && value > 0) value = -value;
  }
  if (!problems.length && pctMode === false && windowDays !== null) assumptions.push("A window only applies to percent moves, so it is ignored here.");
  if (problems.length) return { rule: null, problems, assumptions, readAs: null };
  try {
    const rule = cleanRule({ symbol, field, op, value, windowDays: windowDays ?? 7 });
    return { rule, problems: [], assumptions, readAs: describeRule(rule) };
  } catch (e) { return { rule: null, problems: [e.message], assumptions, readAs: null }; }
}

module.exports = { FIELDS, OPS, MAX_PER_MEMBER, cleanRule, describeRule, conditionFor, evaluate, listRules, createRule, setActive, deleteRule, parseText, fmtValue };
