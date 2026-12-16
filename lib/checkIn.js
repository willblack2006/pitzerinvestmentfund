// Morning check-in: one ranked stack of cards for Today, built from stored data with no AI calls.
//   1. decisions: approvals and votes waiting on this member (lib/needsYou)
//   2. mine:      names the member follows, covers, or that sit in their sectors: new filings, earnings within 7 days,
//                 big moves, a weakened thesis, a review that is stale
//   3. fund:      policy breaches and near-limit, the top of the review queue, earnings within 7 days across holdings
//   4. brief:     one agent brief worth reading (hidden when AI is off or paused, or the member has no AI access)
// Every card has `why` (why it matters) and `actions` (Open / Ask / Approve / Mark reviewed; Snooze is added for all
// but decisions). Ranking is deterministic: group order, then score, then id. Each section has its own deadline and a
// fallback, so one slow source never holds up the rest.
const adb = require("./db");
const sectors = require("./sectors");
const { ptDay } = require("./pacific");

const GROUP_ORDER = { decisions: 0, mine: 1, fund: 2, brief: 3 };
const GROUP_LABEL = { decisions: "Decisions waiting", mine: "My names", fund: "The fund", brief: "Worth reading" };
const CAPS = { decisions: 6, mine: 8, fund: 7, brief: 1 };
const DAY = 864e5;
const MOVE_PCT = 3;
const STALE_REVIEW_DAYS = 90;

const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY);
const enc = encodeURIComponent;
const research = (s, tab = "") => `#/research/${enc(s)}${tab ? `/${tab}` : ""}`;

// ---- Snooze (stored in member prefs as { cardId: "YYYY-MM-DD" } = hidden until that day) ----
const snoozeUntil = (today = ptDay()) => addDays(today, 1);
// A snooze holds while today is before its date.
const isSnoozed = (map, id, today = ptDay()) => !!map && typeof map[id] === "string" && map[id] > today;
const activeSnoozes = (map, today = ptDay()) => Object.fromEntries(Object.entries(map || {}).filter(([, d]) => typeof d === "string" && d > today));
function withSnooze(map, id, today = ptDay()) { return { ...activeSnoozes(map, today), [id]: snoozeUntil(today) }; }

// ---- Ranking ----
function rank(cards) {
  return [...cards].sort((a, b) => GROUP_ORDER[a.group] - GROUP_ORDER[b.group] || b.score - a.score || String(a.id).localeCompare(String(b.id)));
}
// Rank, drop snoozed cards, cap each group.
function assemble(cards, { snoozed = {}, today = ptDay() } = {}) {
  const seen = new Set();
  const live = cards.filter((c) => !isSnoozed(snoozed, c.id, today) && !seen.has(c.id) && seen.add(c.id));
  const counts = {};
  return rank(live).filter((c) => (counts[c.group] = (counts[c.group] || 0) + 1) <= (CAPS[c.group] || 5));
}

const open = (href, label = "Open") => ({ kind: "open", label, href });
const ask = (q) => ({ kind: "ask", label: "Ask", question: q });
const card = (c) => ({ actions: [], ...c, groupLabel: GROUP_LABEL[c.group], snoozable: c.group !== "decisions" });

// ---- Pure card builders ----
function decisionCards(needs) {
  const out = [];
  for (const a of needs?.approvals || []) {
    out.push(card({ id: `approval-${a.id}`, group: "decisions", score: 100 + Math.min(a.ageDays || 0, 60), symbol: a.symbol || null,
      title: a.title, why: a.stale ? `An agent proposal has waited ${a.ageDays} days for a yes or no.` : "An agent proposal is waiting for a yes or no. Nothing changes until someone approves it.",
      actions: [{ kind: "approve", label: "Approve", proposalId: a.id }, open(a.runId ? `#/agents/runs/${a.runId}` : a.link)] }));
  }
  for (const v of needs?.votes || []) {
    out.push(card({ id: `vote-${v.id}`, group: "decisions", score: 120, symbol: v.symbol,
      title: `Vote: ${v.direction} ${v.symbol}`, why: v.title ? `${v.title}. You have not voted yet.` : "A pitch is open for voting and you have not voted yet.",
      actions: [open(v.link, "Vote")] }));
  }
  for (const m of needs?.mentions || []) {
    out.push(card({ id: `mention-${m.id}`, group: "decisions", score: 80, title: `${m.by} mentioned you`, why: String(m.body).slice(0, 120), actions: [open(m.link)] }));
  }
  return out;
}

// names: [{ symbol, why: ["you follow it", ...] }], facts: { events: [{ticker, kind, title, filedDate}], earnings: Map sym->date,
// moves: Map sym->changePct, weak: Map sym->count, reviews: Map sym->{ ageDays|null, owner|null }, mineIds: Set (members' own coverage) }
function myNameCards(names, facts, today = ptDay()) {
  const out = [];
  for (const n of names) {
    const s = n.symbol, because = n.why[0] || "you follow it", capped = `${s} is on your list because ${because}`;
    const ev = (facts.events || []).filter((e) => e.ticker === s);
    if (ev.length) {
      const e = ev[0];
      out.push(card({ id: `mine-filing-${s}-${String(e.filedDate).slice(0, 10)}`, group: "mine", score: 60 + Math.min(ev.length, 3) * 3, symbol: s,
        title: `${s}: ${ev.length > 1 ? `${ev.length} new filings` : "new filing"}`, why: `${e.title || e.kind} (filed ${String(e.filedDate).slice(0, 10)}). ${capped}.`,
        actions: [open(research(s, "filings")), ask(`What changed in the latest ${s} filing, and does it affect the thesis?`)] }));
    }
    const ed = facts.earnings?.get(s);
    if (ed && daysBetween(today, ed) >= 0 && daysBetween(today, ed) <= 7) {
      const d = daysBetween(today, ed);
      out.push(card({ id: `mine-earn-${s}-${ed}`, group: "mine", score: 80 - d * 4, symbol: s,
        title: `${s} reports ${d === 0 ? "today" : d === 1 ? "tomorrow" : `in ${d} days`}`, why: `Earnings can move the stock fast, so reread your thesis before the print. ${capped}.`,
        actions: [open(research(s, "events")), ask(`What should I watch in ${s}'s earnings report?`)] }));
    }
    const mv = facts.moves?.get(s);
    if (Number.isFinite(mv) && Math.abs(mv) >= MOVE_PCT) {
      out.push(card({ id: `mine-move-${s}-${today}`, group: "mine", score: 40 + Math.min(Math.abs(mv), 15), symbol: s,
        title: `${s} is ${mv < 0 ? "down" : "up"} ${Math.abs(mv).toFixed(1)}%`, why: `A move this size usually has a reason worth knowing. ${capped}.`,
        actions: [open(research(s, "overview")), ask(`Why is ${s} ${mv < 0 ? "down" : "up"} today?`)] }));
    }
    const wk = facts.weak?.get(s);
    if (wk) {
      out.push(card({ id: `mine-thesis-${s}`, group: "mine", score: 70, symbol: s,
        title: `${s}: ${wk} thesis pillar${wk > 1 ? "s" : ""} weakened or broken`, why: `The reasons for owning it are under pressure. Decide whether to update the thesis or the position. ${capped}.`,
        actions: [open(research(s, "thesis"))] }));
    }
    const rv = facts.reviews?.get(s);
    if (rv && facts.mineIds?.has(s) && (rv.ageDays == null || rv.ageDays > STALE_REVIEW_DAYS)) {
      out.push(card({ id: `mine-review-${s}`, group: "mine", score: rv.ageDays == null ? 55 : 50, symbol: s,
        title: `${s}: ${rv.ageDays == null ? "never reviewed" : `last reviewed ${rv.ageDays} days ago`}`, why: `You cover this name and it has gone ${rv.ageDays == null ? "unreviewed" : "stale"}. A quick read and a Mark reviewed keeps it current.`,
        actions: [open(research(s, "overview")), { kind: "review", label: "Mark reviewed", symbol: s }] }));
    }
  }
  return out;
}

function fundCards({ checks = [], review = [], earnings = [], skipEarn = new Set() }, today = ptDay()) {
  const out = [];
  checks.forEach((c, i) => {
    const breach = c.level === "breach";
    out.push(card({ id: `fund-policy-${String(c.rule).toLowerCase().replace(/[^a-z]+/g, "-")}-${c.symbol || i}`, group: "fund", score: breach ? 90 : 55, symbol: c.symbol || null,
      title: `${breach ? "Policy breach" : "Near a policy limit"}: ${c.rule}`, why: `${c.detail} ${breach ? "The fund's own rules say this should be fixed or explained." : "It is close enough that the next trade could cross it."}`,
      actions: [open("#/allocation", "Open allocation")] }));
  });
  for (const r of review.slice(0, 3)) {
    const who = r.owner ? `Owner: ${r.owner.name}.` : "No coverage owner yet.";
    const stateText = r.neverReviewed ? "never reviewed" : r.stale ? `stale (last reviewed ${r.reviewAgeDays} days ago)` : `reviewed ${r.reviewAgeDays} days ago`;
    out.push(card({ id: `fund-review-${r.symbol}`, group: "fund", score: 30 + r.score / 4, symbol: r.symbol,
      title: `${r.symbol} needs a review (${stateText})`, why: `${(r.reasons || []).slice(0, 3).join("; ") || "It ranks first in the review queue"}. ${who}`,
      actions: [open(research(r.symbol, "overview")), { kind: "review", label: "Mark reviewed", symbol: r.symbol }] }));
  }
  for (const e of earnings) {
    if (skipEarn.has(e.symbol) || daysBetween(today, e.date) < 0 || daysBetween(today, e.date) > 7) continue;
    const d = daysBetween(today, e.date);
    out.push(card({ id: `fund-earn-${e.symbol}-${e.date}`, group: "fund", score: 65 - d * 3, symbol: e.symbol,
      title: `${e.symbol} reports ${d === 0 ? "today" : d === 1 ? "tomorrow" : `in ${d} days`}`, why: "The fund owns it, so the result moves NAV.",
      actions: [open(research(e.symbol, "events")), ask(`What should I watch in ${e.symbol}'s earnings report?`)] }));
  }
  return out;
}

function briefCard(row) {
  if (!row || !row.brief) return [];
  const o = row.brief, KIND = { filing_flash: "Filing brief", earnings_flash: "Earnings brief", earnings_preview: "Earnings preview", weekly_memo: "Weekly memo", macro_brief: "Macro brief", ownership_watch: "Ownership watch", policy_watch: "Policy watch" }[row.workflow] || "Agent brief";
  return [card({ id: `brief-${row.runId}`, group: "brief", score: 10, symbol: row.symbol || null,
    title: o.headline || o.title || KIND, why: `${KIND}${row.symbol ? ` on ${row.symbol}` : ""}, written by a PIF research agent from filings and fund data. Worth two minutes.`,
    actions: [open(`#/agents/runs/${row.runId}`, "Read")] })];
}

// ---- Gathering ----
const guard = async (name, ms, fn, status) => {
  const t0 = Date.now();
  const r = await sectors.withTimeout(Promise.resolve().then(fn).then((v) => ({ ok: true, v }), (e) => ({ ok: false, e })), ms, { ok: false, timeout: true });
  status[name] = r.ok ? "ok" : r.timeout ? "timeout" : "error";
  status[`${name}Ms`] = Date.now() - t0;
  return r.ok ? r.v : null;
};

// deps override sources in tests: { needs, names, events, earnings, moves, weak, checks, review, brief, aiOn, sectorOf }
async function build(member, { deps = {}, deadlineMs = Number(process.env.CHECKIN_DEADLINE_MS) || 3500, today = ptDay() } = {}) {
  const status = {};
  const prefs = await require("./prefs").getPrefs(member.id);
  const mySectors = prefs.mySectors || [];
  const snoozed = activeSnoozes(prefs.checkInSnoozed, today);
  const aiOn = deps.aiOn ?? (require("./agents/aiOff").aiOn() && !(await require("./llm/quota").paused().catch(() => false)));
  const holdings = (await adb.many("SELECT symbol FROM positions WHERE shares > 0")).map((r) => r.symbol);
  const watch = (await adb.many("SELECT symbol FROM watchlist")).map((r) => r.symbol);
  const covered = new Set();
  try {
    for (const r of await adb.many("SELECT symbol FROM coverage WHERE member_id = ?", [member.id])) covered.add(r.symbol);
    for (const r of await adb.many("SELECT symbol FROM coverage_owner WHERE owner_id = ?", [member.id])) covered.add(r.symbol);
  } catch { /* tables not there yet */ }
  const follows = prefs.myTickers || [];

  // Who is "mine": follows, coverage, and (when sectors are picked) holdings and watchlist names in those sectors.
  const pool = [...new Set([...holdings, ...watch])];
  const sectorOf = {};
  if (mySectors.length && pool.length) {
    const m = deps.sectorOf || await guard("sectors", 2500, async () => Object.fromEntries(Object.entries(await sectors.classify(pool, { timeoutMs: 2000 })).map(([k, v]) => [k, v.sector])), status);
    Object.assign(sectorOf, m || {});
  }
  const mineMap = new Map();
  const add = (s, why) => { const k = String(s).toUpperCase(); if (!mineMap.has(k)) mineMap.set(k, []); mineMap.get(k).push(why); };
  follows.forEach((s) => add(s, "you follow it"));
  covered.forEach((s) => add(s, "you cover it"));
  if (mySectors.length) for (const s of sectors.filterBySector(pool.map((x) => ({ symbol: x })), sectorOf, mySectors)) add(s.symbol, `it is in your sector (${sectorOf[s.symbol]})`);
  const names = [...mineMap].map(([symbol, why]) => ({ symbol, why })).sort((a, b) => a.symbol.localeCompare(b.symbol)).slice(0, 40);
  const mineSyms = names.map((n) => n.symbol);
  const calSyms = [...new Set([...holdings, ...mineSyms])];

  const cards = [];
  const finnhub = require("./sources/finnhub");
  const from = today, to = addDays(today, 7);

  // Earnings once for holdings and my names; both sections read it.
  const earnP = guard("earnings", deadlineMs, async () => deps.earnings ? deps.earnings() : (finnhub.apiKey() ? await finnhub.getEarningsCalendar(calSyms, from, to) : []), status);

  const decisionsP = guard("decisions", deadlineMs, async () => decisionCards(deps.needs || await require("./needsYou").forMember(member)), status);
  const mineP = guard("mine", deadlineMs, async () => {
    if (!names.length) return [];
    const marks = mineSyms.map(() => "?").join(",");
    const events = deps.events || (await adb.many(`SELECT ticker, kind, title, filed_date AS filedDate FROM alt_events WHERE ticker IN (${marks}) AND kind IN ('insider','congress','material','stake','deal','offering') AND filed_date >= ? ORDER BY filed_date DESC, id DESC LIMIT 60`, [...mineSyms, addDays(today, -2)]).catch(() => []));
    const weak = new Map();
    try { for (const r of await adb.many("SELECT symbol, COUNT(*) AS n FROM thesis_pillars WHERE retiredAt IS NULL AND status IN ('weakened','broken') GROUP BY symbol")) weak.set(String(r.symbol).toUpperCase(), Number(r.n)); } catch { /* none */ }
    const moves = new Map();
    for (const m of (deps.moves || (await require("./data/marketScan").scan().then((x) => x.names).catch(() => [])))) if (Number.isFinite(m.changePct)) moves.set(m.symbol, m.changePct);
    const reviews = new Map();
    try {
      const cov = await require("./ideaDesk").coverage();
      for (const r of cov.rows) reviews.set(r.symbol, { ageDays: r.ageDays, owner: r.owner });
    } catch { /* coverage is optional here */ }
    const earnings = new Map(((await earnP) || []).map((e) => [e.symbol, e.date]).filter(([s]) => mineSyms.includes(s)));
    return myNameCards(names, { events, earnings, moves, weak: deps.weak || weak, reviews, mineIds: covered }, today);
  }, status);
  const fundP = guard("fund", deadlineMs, async () => {
    const [checks, review, earn] = await Promise.all([
      deps.checks ? deps.checks() : require("./portfolio").allocation().then((a) => (a.checks || []).filter((c) => c.level === "breach" || c.rule === "Approaching position limit")).catch(() => []),
      deps.review ? deps.review() : require("./reviewQueue").build({ today, deps: { yahoo: { getChart: async () => [] } } }).then((q) => q.rows.filter((r) => r.score > 0)).catch(() => []),
      earnP,
    ]);
    const holdSet = new Set(holdings);
    const earnRows = (earn || []).filter((e) => holdSet.has(e.symbol)).sort((a, b) => a.date.localeCompare(b.date));
    return fundCards({ checks, review, earnings: earnRows }, today);
  }, status);
  const briefP = guard("brief", deadlineMs, async () => {
    if (!aiOn || !(member.canUseAi || member.isAdmin)) return [];
    const row = deps.brief !== undefined ? deps.brief : await adb.one(`SELECT id, workflow, symbol, output FROM agent_runs WHERE status = 'done' AND workflow IN ('filing_flash','earnings_flash','earnings_preview','weekly_memo','macro_brief','ownership_watch','policy_watch') ORDER BY id DESC LIMIT 1`)
      .then((r) => (r ? { runId: r.id, workflow: r.workflow, symbol: r.symbol, brief: JSON.parse(r.output || "null") } : null));
    return briefCard(row);
  }, status);

  const [d, m, f, b] = await Promise.all([decisionsP, mineP, fundP, briefP]);
  // Fund earnings that "My names" already shows are dropped so a name is not listed twice.
  const mineEarn = new Set((m || []).filter((c) => c.id.startsWith("mine-earn-")).map((c) => c.symbol));
  const fundCardsList = (f || []).filter((c) => !(c.id.startsWith("fund-earn-") && mineEarn.has(c.symbol)));
  cards.push(...(d || []), ...(m || []), ...fundCardsList, ...(b || []));
  const stack = assemble(cards, { snoozed, today });
  return {
    asOf: new Date().toISOString(), today, cards: stack, status,
    degraded: Object.entries(status).filter(([k, v]) => !k.endsWith("Ms") && v !== "ok").map(([k]) => k),
    snoozedCount: Object.keys(snoozed).length, mySectors, mineCount: names.length, aiOn,
    empty: stack.length === 0,
  };
}

module.exports = { build, assemble, rank, decisionCards, myNameCards, fundCards, briefCard, snoozeUntil, isSnoozed, activeSnoozes, withSnooze, GROUP_ORDER, GROUP_LABEL, CAPS, MOVE_PCT };
