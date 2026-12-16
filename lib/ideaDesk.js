// E4: idea pipeline (FD-11), coverage matrix (FD-12), pitch rubric (FD-25), decision journal (FD-26).
// Pure helpers first (unit-tested), then the I/O. Reuses pitches, votes, positions, watchlists, members,
// research_notes and lib/metrics; nothing here duplicates them.
const adb = require("./db");
const M = require("./metrics");
const { sqlNow } = require("./db/time");

const err = (message, status = 400) => Object.assign(new Error(message), { status });
const clip = (v, n) => String(v ?? "").trim().slice(0, n);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "") && !Number.isNaN(Date.parse(`${s}T12:00:00Z`));
const today = () => new Date().toISOString().slice(0, 10);
const sym = (s) => M.normSymbol(String(s || ""));
const okSym = (s) => /^[A-Z0-9.-]{1,10}$/.test(s);

// ---------- FD-11 idea pipeline ----------
const STAGES = ["idea", "researching", "pitch_drafted", "voted", "owned", "passed"];
const STAGE_LABEL = { idea: "Idea", researching: "Researching", pitch_drafted: "Pitch drafted", voted: "Voted", owned: "Owned", passed: "Passed" };

// facts: { held, pitchStatus (status of the latest pitch or null), hasThesis, onWatchlist }
function deriveStage(f) {
  if (f.held) return "owned";
  if (f.pitchStatus === "executed") return "passed"; // executed and no longer held: it was sold
  if (f.pitchStatus === "rejected" || f.pitchStatus === "withdrawn") return "passed";
  if (f.pitchStatus === "voting" || f.pitchStatus === "approved") return "voted";
  if (f.pitchStatus === "draft") return "pitch_drafted";
  if (f.hasThesis) return "researching";
  return "idea";
}

async function pipelineFacts() {
  const pos = await adb.many("SELECT symbol FROM positions WHERE shares > 0");
  const wl = await adb.many("SELECT symbol FROM watchlist");
  const items = await adb.many("SELECT i.symbol FROM watchlist_items i JOIN watchlists w ON w.id = i.listId WHERE w.visibility = 'club'");
  const pitches = await adb.many("SELECT id, symbol, status, title, author FROM pitches ORDER BY id");
  const notes = await adb.many("SELECT symbol FROM research_notes WHERE thesis <> ''");
  const facts = new Map();
  const get = (s) => { if (!facts.has(s)) facts.set(s, { symbol: s, held: false, onWatchlist: false, hasThesis: false, pitchStatus: null, pitchId: null, pitchTitle: "" }); return facts.get(s); };
  for (const r of pos) get(sym(r.symbol)).held = true;
  for (const r of [...wl, ...items]) get(sym(r.symbol)).onWatchlist = true;
  for (const r of notes) get(sym(r.symbol)).hasThesis = true;
  for (const p of pitches) { const f = get(sym(p.symbol)); f.pitchStatus = p.status; f.pitchId = p.id; f.pitchTitle = p.title || ""; }
  return [...facts.values()];
}

// Reads the pipeline and records stage changes it observes (auto moves are logged as "auto").
async function pipeline() {
  const facts = await pipelineFacts();
  const saved = new Map((await adb.many("SELECT * FROM idea_stages")).map((r) => [r.symbol, r]));
  const now = sqlNow();
  const cards = [];
  for (const f of facts) {
    const derived = deriveStage(f);
    const row = saved.get(f.symbol);
    let stage = derived, manual = false;
    if (!row) await adb.run("INSERT INTO idea_stages (symbol, stage, manual, updated_by, updated_at) VALUES (?, ?, 0, 'auto', ?) ON CONFLICT(symbol) DO NOTHING", [f.symbol, derived, now]);
    else if (row.manual) { stage = row.stage; manual = true; }
    else if (row.stage !== derived) {
      await adb.run("UPDATE idea_stages SET stage = ?, updated_by = 'auto', updated_at = ? WHERE symbol = ?", [derived, now, f.symbol]);
      await adb.run("INSERT INTO idea_stage_log (symbol, from_stage, to_stage, moved_by, note, at) VALUES (?, ?, ?, 'auto', ?, ?)", [f.symbol, row.stage, derived, "Followed the pitch, watchlist or holdings", now]);
    }
    cards.push({ symbol: f.symbol, stage, derivedStage: derived, manual, held: f.held, onWatchlist: f.onWatchlist, pitchId: f.pitchId, pitchStatus: f.pitchStatus, pitchTitle: f.pitchTitle, hasThesis: f.hasThesis });
  }
  // A manually-placed symbol that isn't in any source still shows (the member added it).
  for (const [s, row] of saved) if (!facts.some((f) => f.symbol === s) && row.manual) cards.push({ symbol: s, stage: row.stage, derivedStage: "idea", manual: true, held: false, onWatchlist: false, pitchId: null, pitchStatus: null, pitchTitle: "", hasThesis: false });
  const log = await adb.many("SELECT * FROM idea_stage_log ORDER BY id DESC LIMIT 40");
  return { stages: STAGES.map((k) => ({ key: k, label: STAGE_LABEL[k], cards: cards.filter((c) => c.stage === k).sort((a, b) => a.symbol.localeCompare(b.symbol)) })), log };
}

async function moveIdea({ symbol, stage, note }, member) {
  const s = sym(symbol);
  if (!okSym(s)) throw err("Enter a valid ticker.");
  const now = sqlNow();
  const row = await adb.one("SELECT * FROM idea_stages WHERE symbol = ?", [s]);
  let to = stage, manual = 1;
  if (stage === null || stage === "auto") { // back to following the pitch/watchlist/holdings
    const f = (await pipelineFacts()).find((x) => x.symbol === s);
    to = f ? deriveStage(f) : "idea"; manual = 0;
  } else if (!STAGES.includes(stage)) throw err(`Stage must be one of: ${STAGES.join(", ")}.`);
  const from = row?.stage || "";
  if (from === to && (row?.manual ? 1 : 0) === manual) return { symbol: s, stage: to, unchanged: true };
  await adb.run("INSERT INTO idea_stages (symbol, stage, manual, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(symbol) DO UPDATE SET stage = excluded.stage, manual = excluded.manual, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
    [s, to, manual, member.name, now]);
  await adb.run("INSERT INTO idea_stage_log (symbol, from_stage, to_stage, moved_by, note, at) VALUES (?, ?, ?, ?, ?, ?)", [s, from, to, member.name, clip(note, 300), now]);
  return { symbol: s, stage: to, manual: !!manual };
}

// ---------- FD-12 coverage matrix ----------
const STALE_DAYS = 90;

// Pure: given each holding's coverers and last review dates, mark uncovered and stale.
// holdings: [{symbol, sector}], coverers: { SYM: [{memberId, name, lastReviewed|null}] }, lastAny: { SYM: iso|null }
function coverageRows(holdings, coverers, lastAny, asOf = today(), staleDays = STALE_DAYS) {
  return holdings.map((h) => {
    const list = coverers[h.symbol] || [];
    const dates = [lastAny[h.symbol], ...list.map((c) => c.lastReviewed)].filter(Boolean).sort();
    const lastReviewed = dates.length ? dates[dates.length - 1] : null;
    const age = lastReviewed ? Math.floor((Date.parse(`${asOf}T12:00:00Z`) - Date.parse(`${lastReviewed}T12:00:00Z`)) / 864e5) : null;
    return { symbol: h.symbol, sector: h.sector || "Unclassified", coverers: list, lastReviewed, ageDays: age, uncovered: list.length === 0, stale: age === null || age > staleDays };
  });
}

async function coverage({ staleDays = STALE_DAYS } = {}) {
  const hold = await adb.many("SELECT symbol, sector FROM positions WHERE shares > 0 ORDER BY symbol");
  const cov = await adb.many("SELECT * FROM coverage");
  const members = await adb.many("SELECT id, name FROM members WHERE active = 1 ORDER BY name");
  const notes = await adb.many("SELECT symbol, author, updatedAt FROM research_notes");
  const pitches = await adb.many("SELECT symbol, authorId, MAX(updatedAt) AS at FROM pitches GROUP BY symbol, authorId");
  const owners = new Map((await adb.many("SELECT * FROM coverage_owner")).map((o) => [sym(o.symbol), o]));
  // Same sector source as Allocation (cached classification); the stored position sector is only a fallback.
  const sectorMap = await require("./sectors").classify(hold.map((h) => sym(h.symbol)));
  const holdings = hold.map((h) => ({ symbol: sym(h.symbol), sector: sectorMap[sym(h.symbol)]?.sector || h.sector, name: sectorMap[sym(h.symbol)]?.name || "" }));
  const byName = new Map(members.map((m) => [m.name, m.id]));
  // Last review per member per symbol: the manual "mark reviewed" date, their own thesis note or their own pitch.
  const own = new Map(); // `${SYM}|${memberId}` -> iso
  const bump = (k, d) => { d = String(d || "").slice(0, 10); if (d && (!own.has(k) || own.get(k) < d)) own.set(k, d); };
  for (const n of notes) if (byName.has(n.author)) bump(`${sym(n.symbol)}|${byName.get(n.author)}`, n.updatedAt);
  for (const p of pitches) if (p.authorId != null) bump(`${sym(p.symbol)}|${p.authorId}`, p.at);
  for (const c of cov) bump(`${sym(c.symbol)}|${c.member_id}`, c.last_reviewed_at);
  const coverers = {};
  for (const c of cov) (coverers[sym(c.symbol)] ||= []).push({ memberId: c.member_id, name: c.member_name, lastReviewed: own.get(`${sym(c.symbol)}|${c.member_id}`) || null });
  // Anyone's review counts for "last reviewed" on the stock (a thesis note is a review), covering or not.
  const lastAny = {};
  for (const [k, d] of own) { const s = k.split("|")[0]; if (!lastAny[s] || lastAny[s] < d) lastAny[s] = d; }
  for (const [s, o] of owners) { const d = String(o.last_reviewed_at || "").slice(0, 10); if (d && (!lastAny[s] || lastAny[s] < d)) lastAny[s] = d; }
  const rows = coverageRows(holdings, coverers, lastAny, today(), staleDays).map((r) => {
    const o = owners.get(r.symbol);
    return { ...r, name: holdings.find((h) => h.symbol === r.symbol)?.name || "",
      owner: o?.owner_id ? { memberId: o.owner_id, name: o.owner_name } : null,
      reviewedAt: o?.last_reviewed_at || null, reviewedBy: o?.reviewed_by || null };
  });
  const sectors = {};
  for (const r of rows) { const s = (sectors[r.sector] ||= { sector: r.sector, holdings: 0, uncovered: 0, stale: 0, members: new Set() }); s.holdings++; if (r.uncovered) s.uncovered++; if (r.stale) s.stale++; for (const c of r.coverers) s.members.add(c.name); }
  return {
    asOf: today(), staleDays, members, rows,
    sectors: Object.values(sectors).map((s) => ({ ...s, members: [...s.members].sort() })).sort((a, b) => a.sector.localeCompare(b.sector)),
    totals: { holdings: rows.length, uncovered: rows.filter((r) => r.uncovered).length, stale: rows.filter((r) => r.stale).length, noOwner: rows.filter((r) => !r.owner).length },
    note: "Last reviewed is the latest of a Mark reviewed, a thesis note or a pitch by a member. Sector is the same classification Allocation uses.",
  };
}

// Admins and traders (PMs) can assign who owns a holding's coverage. memberId null clears it.
async function setOwner({ symbol, memberId }, member) {
  if (!(member.isAdmin || member.canTrade)) throw err("Only an admin or a trader can assign a coverage owner.", 403);
  const s = sym(symbol);
  if (!okSym(s)) throw err("Enter a valid ticker.");
  if (!(await adb.one("SELECT 1 AS x FROM positions WHERE symbol = ? AND shares > 0", [s]))) throw err("That ticker isn't a current holding.", 404);
  if (memberId == null || memberId === "") {
    await adb.run("UPDATE coverage_owner SET owner_id = NULL, owner_name = '', assigned_by = ?, assigned_at = ? WHERE symbol = ?", [member.name, sqlNow(), s]);
    return { symbol: s, owner: null };
  }
  const m = await adb.one("SELECT id, name FROM members WHERE id = ? AND active = 1", [Number(memberId)]);
  if (!m) throw err("That member isn't on the club roster.");
  await adb.run(`INSERT INTO coverage_owner (symbol, owner_id, owner_name, assigned_by, assigned_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(symbol) DO UPDATE SET owner_id = excluded.owner_id, owner_name = excluded.owner_name, assigned_by = excluded.assigned_by, assigned_at = excluded.assigned_at`,
  [s, m.id, m.name, member.name, sqlNow()]);
  return { symbol: s, owner: { memberId: m.id, name: m.name } };
}

// Any member can mark a current holding reviewed; the date and the reviewer are kept on the holding itself.
async function markHoldingReviewed(symbol, member) {
  const s = sym(symbol);
  if (!okSym(s)) throw err("Enter a valid ticker.");
  if (!(await adb.one("SELECT 1 AS x FROM positions WHERE symbol = ? AND shares > 0", [s]))) throw err("That ticker isn't a current holding.", 404);
  const at = sqlNow();
  await adb.run(`INSERT INTO coverage_owner (symbol, last_reviewed_at, reviewed_by_id, reviewed_by) VALUES (?, ?, ?, ?)
    ON CONFLICT(symbol) DO UPDATE SET last_reviewed_at = excluded.last_reviewed_at, reviewed_by_id = excluded.reviewed_by_id, reviewed_by = excluded.reviewed_by`,
  [s, at, member.id, member.name]);
  return { symbol: s, reviewedAt: at, reviewedBy: member.name };
}

async function setCoverage({ symbol, memberId, covered }, member) {
  const s = sym(symbol);
  if (!okSym(s)) throw err("Enter a valid ticker.");
  const target = memberId ? Number(memberId) : member.id;
  if (target !== member.id && !member.isAdmin) throw err("Only an admin can change coverage for someone else.", 403);
  const m = await adb.one("SELECT id, name FROM members WHERE id = ? AND active = 1", [target]);
  if (!m) throw err("That member isn't on the club roster.");
  if (covered === false) await adb.run("DELETE FROM coverage WHERE symbol = ? AND member_id = ?", [s, m.id]);
  else await adb.run("INSERT INTO coverage (symbol, member_id, member_name) VALUES (?, ?, ?) ON CONFLICT(symbol, member_id) DO NOTHING", [s, m.id, m.name]);
  return { symbol: s, memberId: m.id, covered: covered !== false };
}

async function markReviewed(symbol, member) {
  const s = sym(symbol);
  const r = await adb.run("UPDATE coverage SET last_reviewed_at = ? WHERE symbol = ? AND member_id = ?", [sqlNow(), s, member.id]);
  if (!r.changes) throw err("Take coverage of this stock first, then mark it reviewed.", 409);
  return { symbol: s };
}

// ---------- FD-25 pitch rubric ----------
const CRITERIA = ["thesis", "valuation", "risks", "catalysts", "sizing"];
const CRITERIA_HELP = {
  thesis: "Is the reason to own it clear, specific and differentiated?",
  valuation: "Does the price leave a margin of safety for the base case?",
  risks: "Are the ways it goes wrong named and survivable?",
  catalysts: "Is there something that makes the market notice, with a date or a window?",
  sizing: "Is the proposed size right for the conviction and the fund's limits?",
};

function cleanScores(b) {
  const out = {};
  for (const c of CRITERIA) {
    const n = Number(b?.[c]);
    if (!Number.isInteger(n) || n < 1 || n > 5) throw err(`Score ${c} from 1 to 5.`);
    out[c] = n;
  }
  return out;
}

// Pure: averages per criterion and overall. rows: [{thesis,...}]
function rubricAverages(rows) {
  if (!rows.length) return { count: 0, perCriterion: null, overall: null };
  const per = {};
  for (const c of CRITERIA) per[c] = Math.round((rows.reduce((s, r) => s + Number(r[c]), 0) / rows.length) * 100) / 100;
  const overall = Math.round((CRITERIA.reduce((s, c) => s + per[c], 0) / CRITERIA.length) * 100) / 100;
  return { count: rows.length, perCriterion: per, overall };
}

async function getRubric(pitchId, member) {
  const p = await adb.one("SELECT id, status FROM pitches WHERE id = ?", [pitchId]);
  if (!p) throw err("Pitch not found.", 404);
  const rows = await adb.many("SELECT r.*, m.name FROM pitch_rubric r LEFT JOIN members m ON m.id = r.member_id WHERE r.pitch_id = ?", [pitchId]);
  const mine = member ? rows.find((r) => r.member_id === member.id) || null : null;
  // Same blind rule as the vote: while voting is open, scores stay hidden until you have scored or voted.
  const voted = member ? !!(await adb.one("SELECT 1 AS x FROM votes WHERE pitchId = ? AND memberId = ?", [pitchId, member.id])) : false;
  const blind = p.status === "voting" && !mine && !voted;
  return {
    pitchId: p.id, status: p.status, criteria: CRITERIA.map((k) => ({ key: k, help: CRITERIA_HELP[k] })), scale: "1 (weak) to 5 (strong)",
    mine, blind, count: rows.length,
    averages: blind ? null : rubricAverages(rows),
    scores: blind ? [] : rows.map((r) => ({ name: r.name || "", ...Object.fromEntries(CRITERIA.map((c) => [c, r[c]])), comment: r.comment })),
    canScore: !!member && !["withdrawn", "rejected", "executed"].includes(p.status),
  };
}

async function saveRubric(pitchId, b, member) {
  const p = await adb.one("SELECT id, status FROM pitches WHERE id = ?", [pitchId]);
  if (!p) throw err("Pitch not found.", 404);
  if (["withdrawn", "rejected", "executed"].includes(p.status)) throw err("This pitch is closed, so it can't be scored.", 409);
  const s = cleanScores(b);
  await adb.run(`INSERT INTO pitch_rubric (pitch_id, member_id, thesis, valuation, risks, catalysts, sizing, comment, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(pitch_id, member_id) DO UPDATE SET thesis = excluded.thesis, valuation = excluded.valuation, risks = excluded.risks, catalysts = excluded.catalysts, sizing = excluded.sizing, comment = excluded.comment, updated_at = excluded.updated_at`,
    [p.id, member.id, s.thesis, s.valuation, s.risks, s.catalysts, s.sizing, clip(b.comment, 1000), sqlNow()]);
  return getRubric(pitchId, member);
}

// ---------- FD-26 decision journal ----------
// Pure: what actually happened. A buy/add was right if the stock rose; a sell/trim if it fell
// (the fund avoided the move). Return uses the shared M.gain (value / cost - 1).
function journalResult(entry, currentPrice, asOf = today()) {
  const base = Number(entry.price_at_decision);
  const sellSide = entry.direction === "sell" || entry.direction === "trim";
  const due = entry.review_date <= asOf;
  if (!(base > 0) || !Number.isFinite(currentPrice)) return { available: false, reviewDue: due, reason: !(base > 0) ? "No price was recorded at the decision." : "No current price is available." };
  const move = M.gain(currentPrice, base);
  const forDecision = sellSide ? -move : move;
  const exp = entry.expected_return_pct;
  return { available: true, reviewDue: due, label: due ? "Result at review" : "So far", currentPrice, move, decisionReturn: forDecision, right: forDecision > 0, vsExpectedPts: Number.isFinite(exp) ? forDecision * 100 - exp : null };
}

async function listJournal() {
  const rows = await adb.many("SELECT * FROM decision_journal ORDER BY review_date, id");
  const symbols = [...new Set(rows.map((r) => r.symbol))];
  const px = symbols.length ? await require("./prices").latestPrices(symbols).catch(() => ({})) : {};
  const entries = rows.map((r) => ({ ...r, result: journalResult(r, px[r.symbol]?.price ?? NaN) }));
  // Executed trades and decided pitches that have no entry yet.
  const haveTx = new Set(rows.map((r) => r.transaction_id).filter((x) => x != null));
  const havePitch = new Set(rows.filter((r) => r.kind === "vote").map((r) => r.pitch_id));
  const trades = await adb.many("SELECT id, date, type, symbol, shares, price, pitchId FROM transactions WHERE type IN ('buy','sell') ORDER BY date DESC, id DESC LIMIT 60");
  const pitches = await adb.many("SELECT id, symbol, direction, title, status, priceAtPitch FROM pitches WHERE status IN ('approved','rejected','executed') ORDER BY updatedAt DESC LIMIT 60");
  return {
    asOf: today(), entries,
    missing: {
      trades: trades.filter((t) => !haveTx.has(t.id)).slice(0, 15),
      votes: pitches.filter((p) => !havePitch.has(p.id)).slice(0, 15),
    },
    note: "Results use today's price against the price at the decision, through the shared metrics. A sell or trim counts as right if the stock fell.",
  };
}

async function addJournal(b, member) {
  const kind = b.kind === "vote" ? "vote" : "trade";
  let symbol, direction, decidedOn, price = null, source = "", pitchId = null, txId = null;
  if (kind === "trade" && b.transactionId) {
    const t = await adb.one("SELECT * FROM transactions WHERE id = ?", [Number(b.transactionId)]);
    if (!t || !["buy", "sell"].includes(t.type)) throw err("That transaction isn't a buy or sell.", 404);
    if (await adb.one("SELECT 1 AS x FROM decision_journal WHERE transaction_id = ?", [t.id])) throw err("That trade is already in the journal.", 409);
    symbol = sym(t.symbol); direction = t.type; decidedOn = t.date; price = t.price > 0 ? t.price : null; source = "trade price"; txId = t.id; pitchId = t.pitchId ?? null;
  } else if (b.pitchId) {
    const p = await adb.one("SELECT * FROM pitches WHERE id = ?", [Number(b.pitchId)]);
    if (!p) throw err("Pitch not found.", 404);
    symbol = sym(p.symbol); direction = p.direction; decidedOn = today(); pitchId = p.id;
    price = p.priceAtPitch > 0 ? p.priceAtPitch : null; source = price ? "price when pitched" : "";
    if (!price) { const q = await require("./prices").latestPrices([symbol]).catch(() => ({})); if (q[symbol]?.price > 0) { price = q[symbol].price; source = "price when recorded"; } }
  } else throw err("Pick a trade or a pitch to record a decision for.");
  const expected = clip(b.expectedOutcome, 2000);
  if (!expected) throw err("Write the expected outcome.");
  if (!isDate(b.reviewDate) || b.reviewDate <= today()) throw err("Pick a review date in the future (YYYY-MM-DD).");
  const exp = b.expectedReturnPct === "" || b.expectedReturnPct == null ? null : Number(b.expectedReturnPct);
  if (exp !== null && !Number.isFinite(exp)) throw err("Expected return must be a number (percent).");
  return adb.one(`INSERT INTO decision_journal (kind, pitch_id, transaction_id, symbol, direction, decided_on, price_at_decision, price_source, expected_outcome, expected_return_pct, review_date, member_id, member_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`, [kind, pitchId, txId, symbol, direction, decidedOn, price, source, expected, exp, b.reviewDate, member.id, member.name]);
}

async function updateJournal(id, b, member) {
  const e = await adb.one("SELECT * FROM decision_journal WHERE id = ?", [id]);
  if (!e) throw err("Entry not found.", 404);
  if (!member.isAdmin && e.member_id !== member.id) throw err("Only the author or an admin can edit this entry.", 403);
  const rd = b.reviewDate !== undefined ? b.reviewDate : e.review_date;
  if (!isDate(rd)) throw err("Review date must be YYYY-MM-DD.");
  await adb.run("UPDATE decision_journal SET expected_outcome = ?, review_date = ?, review_note = ?, updated_at = ? WHERE id = ?",
    [b.expectedOutcome !== undefined ? clip(b.expectedOutcome, 2000) : e.expected_outcome, rd, b.reviewNote !== undefined ? clip(b.reviewNote, 2000) : e.review_note, sqlNow(), id]);
  return adb.one("SELECT * FROM decision_journal WHERE id = ?", [id]);
}

async function deleteJournal(id, member) {
  const e = await adb.one("SELECT * FROM decision_journal WHERE id = ?", [id]);
  if (!e) throw err("Entry not found.", 404);
  if (!member.isAdmin && e.member_id !== member.id) throw err("Only the author or an admin can delete this entry.", 403);
  await adb.run("DELETE FROM decision_journal WHERE id = ?", [id]);
}

module.exports = {
  STAGES, STAGE_LABEL, deriveStage, pipeline, moveIdea,
  coverageRows, coverage, setCoverage, markReviewed, setOwner, markHoldingReviewed, STALE_DAYS,
  CRITERIA, rubricAverages, getRubric, saveRubric,
  journalResult, listJournal, addJournal, updateJournal, deleteJournal,
};
