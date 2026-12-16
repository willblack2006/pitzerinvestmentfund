// Evidence lifecycle around a pitch: research -> pitch -> vote -> trade -> tripwires -> review.
// Deterministic (no model calls); reads what the app already stores. Pieces:
//   prefill()           the pitch form's starting values, with where each came from
//   candidates()        approved/executed pitches a trade can be linked to
//   afterTrade()        a linked buy flips an approved pitch to executed and seeds follow-through
//   seedFollowThrough() tripwires, review date and a watch (idempotent)
//   outcome()           linked trades, cost, value, return since execution against SPY
//   reviewDue()/reviewDraft()/writeReview()  post-mortem entries in the decision journal
const adb = require("./db");
const { sqlNow } = require("./db/time");
const { dcfValue } = require("./dcf");
const pitchReview = require("./pitchReview");

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const num = (v) => (v === undefined || v === null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const r2 = (x) => (isNum(x) ? Math.round(x * 100) / 100 : null);
const today = () => new Date().toISOString().slice(0, 10);
const clip = (s, n) => String(s || "").trim().slice(0, n);
const FROM = new Set(["dcf", "whycheap", "desk", "ask", "thesis"]);
const pct = (x, d = 1) => (isNum(x) ? `${x >= 0 ? "+" : "-"}${Math.abs(x * 100).toFixed(d)}%` : "n/a");
const usd = (x) => (isNum(x) ? `$${x.toFixed(2)}` : "n/a");

// ---------- 1. Prefill ----------

// Pure: the DCF block of the form from client-sent inputs. value wins if sent; else it is computed.
function dcfBlock(d) {
  if (!d) return null;
  const fcf = num(d.fcf), g = num(d.g), gT = num(d.gT), r = num(d.r), shares = num(d.shares), netCash = num(d.netCash) ?? 0;
  let value = num(d.value);
  if (value == null && fcf != null && g != null && gT != null && r != null && shares != null) value = dcfValue({ fcf, g, gT, r, shares, netCash })?.perShare ?? null;
  if (value == null || !(value > 0)) return null;
  const parts = [];
  if (fcf != null) parts.push(`starting free cash flow ${fcf >= 1e6 ? `$${(fcf / 1e6).toFixed(0)}M` : `$${fcf}`}`);
  if (g != null) parts.push(`${(g * 100).toFixed(1)}% growth for years 1 to 5`);
  if (gT != null) parts.push(`${(gT * 100).toFixed(1)}% terminal growth`);
  if (r != null) parts.push(`${(r * 100).toFixed(1)}% discount rate (WACC)`);
  return { value: r2(value), inputs: { fcf, g, gT, r }, note: `DCF value ${usd(value)} per share${parts.length ? `: ${parts.join(", ")}` : ""}.` };
}

// Pure: the sizing line, capped at the fund's per-position limit.
function sizeLine(sizing, settings = {}) {
  const cap = num(settings.maxPositionPct);
  let suggested = isNum(sizing?.suggestedPct) ? sizing.suggestedPct : null;
  if (suggested != null && cap != null && suggested > cap) suggested = cap;
  return { suggestedPct: suggested, capPct: cap };
}

async function ownRun(ref, member, workflow) {
  const id = Number(ref);
  if (!Number.isInteger(id) || id <= 0) return null;
  const r = await adb.one("SELECT id, workflow, memberId, symbol, output, createdAt FROM agent_runs WHERE id = ? AND status = 'done'", [id]);
  if (!r || (workflow && r.workflow !== workflow)) return null;
  if (!member?.isAdmin && r.memberId !== member?.id) return null; // Ask threads are private to the asker
  try { return { ...r, output: JSON.parse(r.output || "{}") }; } catch { return null; }
}

// deps: { prices, sizing, whyCheap, settings } for tests. Never throws: a missing source just doesn't fill its field.
async function prefill(symbol, { from, ref, dcf, member, deps = {} } = {}) {
  const sym = String(symbol).toUpperCase();
  const src = FROM.has(from) ? from : "";
  const out = { symbol: sym, price: null, thesis: "", targetPrice: null, fields: {}, sources: {}, links: [] };
  const set = (field, value, label, href) => {
    if (value == null || value === "") return;
    out.fields[field] = value;
    out.sources[field] = { label, href: href || null };
  };
  const link = (label, href) => { if (href && !out.links.some((l) => l.href === href)) out.links.push({ label, href }); };
  const base = `#/research/${encodeURIComponent(sym)}`;

  const prices = await (deps.prices ? deps.prices([sym]) : require("./prices").latestPrices([sym])).catch(() => ({}));
  out.price = prices[sym]?.price ?? null;

  const note = await adb.one("SELECT thesis AS thesis, targetPrice AS targetPrice FROM research_notes WHERE symbol = ?", [sym]);
  out.thesis = note?.thesis || "";
  out.targetPrice = note?.targetPrice ?? null;
  if (note?.thesis) { set("thesis", note.thesis, "Thesis tab", `${base}/thesis`); link("Thesis", `${base}/thesis`); }
  if (note?.targetPrice) set("basePrice", note.targetPrice, "Thesis tab target", `${base}/thesis`);

  const block = src === "dcf" ? dcfBlock(dcf) : null;
  if (block) {
    set("basePrice", block.value, "Valuation DCF", `${base}/valuation`);
    set("valuation", `${block.note}\nSource: ${base}/valuation`, "Valuation DCF", `${base}/valuation`);
    out.dcf = block;
    link("Valuation (DCF)", `${base}/valuation`);
  } else if (src === "dcf") out.notes = [...(out.notes || []), "The DCF value wasn't sent, so only the Thesis tab fields were filled."];

  // Risks: the monthly bear case and weakened thesis pillars, plus the why-cheap checks that lean value trap.
  const risks = [];
  try {
    const bc = (await adb.many("SELECT body FROM bear_cases WHERE symbol = ? AND status = 'done' AND dry_run = 0 ORDER BY id DESC LIMIT 1", [sym]))[0];
    const b = bc ? JSON.parse(bc.body || "{}") : null;
    if (b?.bearCase) risks.push(`Bear case: ${clip(b.bearCase, 400)}`);
    for (const x of (b?.risks || []).slice(0, 4)) risks.push(`Risk: ${clip(x, 160)}`);
  } catch { /* none stored */ }
  try {
    for (const p of await adb.many("SELECT title, status FROM thesis_pillars WHERE symbol = ? AND retiredAt IS NULL AND status IN ('weakened','broken') LIMIT 4", [sym])) risks.push(`Thesis pillar ${p.status}: ${clip(p.title, 160)}`);
  } catch { /* table missing */ }

  if (src === "whycheap") {
    const wc = deps.whyCheap ? await deps.whyCheap(sym) : await require("./agents/workflows/whyCheap").latest(sym).catch(() => null);
    const o = wc?.output;
    if (o) {
      const verdict = { likely_real_discount: "Leans real discount", likely_value_trap: "Leans value trap", unclear: "Unclear" }[o.verdict] || "";
      if (!out.fields.thesis) set("thesis", [o.headline, o.summary].filter(Boolean).join(" "), `Why is it cheap? (${verdict})`, `#/why-cheap/${encodeURIComponent(sym)}`);
      for (const c of (o.checks || []).filter((c) => c.leans === "trap")) risks.push(`${clip(c.label, 60)}: ${clip(c.finding, 200)}`);
      for (const q of (o.questions || []).slice(0, 3)) risks.push(`Open question: ${clip(q, 200)}`);
      set("variantView", o.verdict === "likely_real_discount" ? "The stock screens cheap against peers and the checks found no reason for it (see Why is it cheap)." : "", "Why is it cheap?", `#/why-cheap/${encodeURIComponent(sym)}`);
      link("Why is it cheap?", `#/why-cheap/${encodeURIComponent(sym)}`);
    } else out.notes = [...(out.notes || []), "No why-cheap investigation is stored for this ticker yet."];
  } else if (src === "ask") {
    const run = await ownRun(ref, member, null);
    const ans = run?.output?.answer;
    if (ans && (!run.symbol || run.symbol === sym || new RegExp(`\\b${sym}\\b`).test(ans))) {
      if (!out.fields.thesis) set("thesis", clip(ans, 900), "Ask answer", `#/agents/runs/${run.id}`);
      link("Ask answer", `#/agents/runs/${run.id}`);
    } else out.notes = [...(out.notes || []), "That Ask answer wasn't found or isn't yours, so nothing was copied from it."];
  } else if (src === "desk") {
    const card = (await require("./ideaDesk").pipeline().catch(() => null))?.stages?.flatMap((s) => s.cards).find((c) => c.symbol === sym);
    if (card) {
      set("title", `${sym} from the idea pipeline${card.stage ? ` (${card.stage})` : ""}`, "Idea pipeline", "#/pipeline");
      link("Idea pipeline", "#/pipeline");
    }
  }

  if (risks.length) set("risks", risks.slice(0, 8).map((r) => `- ${r}`).join("\n"), "Bear case, thesis pillars and checks", `${base}/thesis`);

  // Suggested size from the sizing helper (conviction 3 until the author sets confidence) and the fund cap.
  try {
    const sizing = deps.sizing ? await deps.sizing(sym) : await require("./sizing").forSymbol(sym, { conviction: 3, direction: "buy" });
    const settings = deps.settings || (await require("./settings").getSettings());
    const s = sizeLine(sizing, settings);
    out.sizing = { ...s, advisory: true };
    if (s.suggestedPct != null) set("sizePct", Math.round(s.suggestedPct * 10) / 10, `Sizing helper${s.capPct != null ? `, capped at the fund's ${s.capPct}% limit` : ""}`, null);
  } catch { /* the sizing helper has its own page */ }

  link("Research page", base);
  return out;
}

// ---------- 2. Pitch <-> trade link ----------

const FIT_DIRS = { buy: ["buy", "add"], sell: ["trim", "sell"] };

// Approved or executed pitches for a symbol, newest first. `fits` marks the direction a buy or sell expects.
async function candidates(symbol, type = "buy", q = adb) {
  const rows = await q.many("SELECT id, status, direction, title, author, createdAt, basePrice, sizePct FROM pitches WHERE symbol = ? AND status IN ('approved','executed') ORDER BY id DESC", [String(symbol).toUpperCase()]);
  const dirs = FIT_DIRS[type === "sell" ? "sell" : "buy"];
  const list = rows.map((p) => ({ ...p, fits: dirs.includes(p.direction) }));
  const pool = type === "sell" ? list : list.filter((p) => p.fits);
  const fitting = list.filter((p) => p.fits);
  return { candidates: pool, defaultId: fitting.length === 1 ? fitting[0].id : null };
}

// What pitchId a buy or sell should carry. An explicit choice must be a real approved/executed pitch for the symbol
// (a buy needs a buy/add pitch); with none, it is stamped only when exactly one pitch fits.
async function resolveLink(t, q = adb) {
  if (t.type !== "buy" && t.type !== "sell") return null;
  if (t.pitchId) {
    const p = await q.one("SELECT id, status, direction, symbol FROM pitches WHERE id = ?", [t.pitchId]);
    const okDir = t.type === "sell" || (p && ["buy", "add"].includes(p.direction));
    if (!p || p.symbol !== t.symbol || !["approved", "executed"].includes(p.status) || !okDir) {
      throw Object.assign(new Error(`Pitch #${t.pitchId} can't be linked: it must be an approved or executed ${t.type === "buy" ? "buy" : ""} pitch for ${t.symbol}.`), { status: 400 });
    }
    return p.id;
  }
  return (await candidates(t.symbol, t.type, q)).defaultId;
}

// After a trade is recorded: a linked buy of an approved pitch marks it executed and seeds the follow-through.
// `member` is the person recording it (for the feed). Never throws: the trade is already in the ledger.
async function afterTrade(tx, member = null) {
  try {
    if (!tx?.pitchId || tx.type !== "buy") return null;
    const p = await adb.one("SELECT * FROM pitches WHERE id = ?", [tx.pitchId]);
    if (!p) return null;
    let flipped = false;
    if (p.status === "approved") {
      const r = await adb.run("UPDATE pitches SET status='executed', updatedAt=? WHERE id=? AND status='approved'", [sqlNow(), p.id]);
      flipped = !!r.changes;
    }
    const fresh = await adb.one("SELECT * FROM pitches WHERE id = ?", [p.id]);
    const seeded = await seedFollowThrough(fresh);
    if (flipped) {
      require("./feed/activity").pitchDecided(fresh, "executed", member, null);
      try { require("./platform/bus").emit("pitch_status", { pitchId: p.id, symbol: p.symbol, status: "executed", from: "approved" }); } catch { /* optional */ }
      try {
        const authorId = fresh.authorId ?? (await adb.one("SELECT id FROM members WHERE name = ?", [fresh.author]))?.id ?? null;
        if (authorId != null && authorId !== member?.id) await require("./notify").notify([authorId], { type: "pitchResult", title: `${fresh.direction} ${fresh.symbol}: pitch executed`, body: "A trade linked to your pitch was recorded.", link: `#/pitches/${p.id}` });
      } catch { /* notification is best effort */ }
    }
    return { pitchId: p.id, flipped, ...seeded };
  } catch (e) { console.error("[pitchLifecycle] afterTrade", e.message); return null; }
}

// ---------- 3. Follow-through ----------

// Tripwires, review date and watch for an approved or executed buy/add pitch. Safe to call again.
async function seedFollowThrough(p) {
  if (!p || !["approved", "executed"].includes(p.status)) return { tripwires: 0, watch: false };
  const added = await pitchReview.seedTripwires(p);
  let watch = false;
  if (["buy", "add"].includes(p.direction)) {
    const r = await adb.run("INSERT INTO watchlist (symbol, note, sourcedFrom) VALUES (?, ?, ?) ON CONFLICT (symbol) DO NOTHING", [p.symbol, `Pitch #${p.id}`, `pitch #${p.id}`]);
    watch = !!r.changes;
  }
  return { tripwires: added, watch };
}

// ---------- outcome ----------

const day = (s) => String(s || "").slice(0, 10);

// Pure: trades [{date,type,shares,price,amount,costBasis}] and the latest price. Cost counts fees; value is what
// the shares still held are worth now; return is (value now + sale proceeds) / cost - 1.
function outcomeMath(trades, price) {
  const buys = trades.filter((t) => t.type === "buy"), sells = trades.filter((t) => t.type === "sell");
  const boughtShares = buys.reduce((s, t) => s + t.shares, 0);
  const soldShares = sells.reduce((s, t) => s + t.shares, 0);
  const cost = buys.reduce((s, t) => s + t.shares * t.price + (t.amount || 0), 0);
  const proceeds = sells.reduce((s, t) => s + t.shares * t.price - (t.amount || 0), 0);
  const soldCost = sells.reduce((s, t) => s + (t.costBasis || 0), 0);
  const shares = boughtShares - soldShares;
  const value = isNum(price) ? shares * price : null;
  const costOpen = cost - soldCost; // cost of what is still held
  const ret = value != null && cost > 0 ? (value + proceeds) / cost - 1 : null;
  return {
    boughtShares, soldShares, shares, cost: r2(cost), proceeds: r2(proceeds), currentValue: r2(value),
    costOpen: r2(costOpen), unrealized: value != null ? r2(value - costOpen) : null, realized: r2(proceeds - soldCost),
    returnPct: ret, firstDate: trades.length ? trades.map((t) => t.date).sort()[0] : null,
  };
}

// Pure: total-return from the first bar on or after `start` to the last bar (bars carry total-return closes).
function windowReturn(bars, start) {
  const b = (bars || []).filter((x) => isNum(x.close) && x.close > 0).sort((a, c) => String(a.date).localeCompare(String(c.date)));
  if (b.length < 2 || !start) return null;
  const first = b.find((x) => String(x.date) >= start);
  const last = b[b.length - 1];
  if (!first || first === last) return null;
  return last.close / first.close - 1;
}

// deps: { prices, spyBars } for tests.
async function outcome(p, { deps = {} } = {}) {
  const trades = await adb.many("SELECT id, date, type, shares, price, amount, costBasis FROM transactions WHERE pitchId = ? AND type IN ('buy','sell') ORDER BY date, id", [p.id]);
  const px = await (deps.prices ? deps.prices([p.symbol]) : require("./prices").latestPrices([p.symbol])).catch(() => ({}));
  const price = px[p.symbol]?.price ?? null;
  const m = outcomeMath(trades, price);
  let spy = null, spyNote = "";
  if (m.firstDate) {
    try {
      const bars = deps.spyBars ? await deps.spyBars() : (await require("./prices").trHistories(["SPY"], require("./prices").rangeCovering(m.firstDate)))["SPY"];
      spy = windowReturn(bars, m.firstDate);
      if (spy == null) spyNote = "Not enough benchmark history since the first trade.";
    } catch { spyNote = "The benchmark's price history couldn't be loaded."; }
  }
  return {
    trades, ...m, currentPrice: price, spyReturn: spy, spyNote,
    vsSpy: isNum(m.returnPct) && isNum(spy) ? m.returnPct - spy : null,
    // Execution date is the first linked buy (the flip to "executed" has no column of its own).
    executedAt: trades.find((t) => t.type === "buy")?.date || null,
  };
}

// ---------- 4. Review queue and post-mortem ----------

// Pitches (approved/executed) whose review date has passed, or with a tripped tripwire, and no review entry yet.
async function reviewDue({ now = today() } = {}) {
  const pitches = await adb.many("SELECT * FROM pitches WHERE status IN ('approved','executed') ORDER BY id");
  if (!pitches.length) return [];
  const wires = await adb.many("SELECT * FROM tripwires WHERE pitchId IS NOT NULL");
  const done = new Set((await adb.many("SELECT pitch_id FROM decision_journal WHERE kind = 'review' AND pitch_id IS NOT NULL")).map((r) => r.pitch_id));
  const out = [];
  for (const p of pitches) {
    if (done.has(p.id)) continue;
    const mine = wires.filter((w) => w.pitchId === p.id);
    const rb = mine.find((w) => w.kind === "review_by");
    const reviewDate = rb?.dueDate || null;
    const tripped = mine.filter((w) => w.status === "tripped");
    const dateDue = !!reviewDate && reviewDate <= now;
    if (!dateDue && !tripped.length) continue;
    out.push({
      pitchId: p.id, symbol: p.symbol, direction: p.direction, title: p.title || "", status: p.status, reviewDate,
      reasons: [dateDue ? `Review date ${reviewDate} has passed` : "", ...tripped.map((w) => `Tripwire tripped: ${w.note || w.kind}`)].filter(Boolean),
      tripped: tripped.length, link: `#/pitches/${p.id}`,
    });
  }
  return out;
}

const WIRE = { active: "still active", tripped: "tripped", resolved: "resolved" };

// Prefilled text for the post-mortem: thesis, outcome numbers, tripwire status.
async function reviewDraft(p, { deps = {} } = {}) {
  const o = await outcome(p, { deps });
  const wires = await adb.many("SELECT kind, value, dueDate, note, status, trippedDetail FROM tripwires WHERE pitchId = ? ORDER BY id", [p.id]);
  const lines = [];
  lines.push(`Thesis: ${clip(p.thesis, 600) || "(none written)"}`);
  if (p.basePrice) lines.push(`Target: ${usd(p.basePrice)} base${p.bearPrice ? `, ${usd(p.bearPrice)} bear` : ""}${p.bullPrice ? `, ${usd(p.bullPrice)} bull` : ""}. Price at pitch: ${usd(p.priceAtPitch)}. Price now: ${usd(o.currentPrice)}.`);
  if (o.trades.length) lines.push(`Trades: ${o.boughtShares} shares bought for ${usd(o.cost)}${o.soldShares ? `, ${o.soldShares} sold for ${usd(o.proceeds)}` : ""}; ${o.shares} held, worth ${usd(o.currentValue)}. Return since ${o.executedAt || o.firstDate}: ${pct(o.returnPct)}${isNum(o.spyReturn) ? ` against SPY ${pct(o.spyReturn)} (${pct(o.vsSpy)} difference)` : ""}.`);
  else lines.push(`No trades were recorded against this pitch. Price since pitch: ${p.priceAtPitch && o.currentPrice ? pct(o.currentPrice / p.priceAtPitch - 1) : "n/a"}.`);
  if (wires.length) lines.push(`Tripwires: ${wires.map((w) => `${w.note || w.kind} (${WIRE[w.status] || w.status}${w.trippedDetail ? `: ${w.trippedDetail}` : ""})`).join("; ")}.`);
  lines.push("What happened, and what did we learn?");
  return { pitchId: p.id, symbol: p.symbol, text: lines.join("\n"), outcome: o, tripwires: wires };
}

// Creates the journal entry (kind 'review') linked to the pitch. One per pitch; the author's note starts from the draft.
async function writeReview(p, { note, member, deps = {} }) {
  if (!["approved", "executed", "rejected"].includes(p.status)) { const e = new Error("Only decided pitches can be reviewed."); e.status = 409; throw e; }
  if (await adb.one("SELECT 1 AS x FROM decision_journal WHERE kind = 'review' AND pitch_id = ?", [p.id])) { const e = new Error("This pitch already has a review in the journal."); e.status = 409; throw e; }
  const d = await reviewDraft(p, { deps });
  const text = clip(note, 4000) || d.text;
  const o = d.outcome;
  const expected = p.basePrice && p.priceAtPitch ? (p.basePrice / p.priceAtPitch - 1) * 100 : null;
  return adb.one(`INSERT INTO decision_journal (kind, pitch_id, transaction_id, symbol, direction, decided_on, price_at_decision, price_source, expected_outcome, expected_return_pct, review_date, review_note, member_id, member_name)
    VALUES ('review', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
  [p.id, p.symbol, p.direction, day(p.createdAt), p.priceAtPitch > 0 ? p.priceAtPitch : null, p.priceAtPitch > 0 ? "price when pitched" : "",
    clip(p.thesis, 2000) || `Pitch #${p.id}`, isNum(expected) ? Math.round(expected * 10) / 10 : null, today(), text, member?.id ?? null, member?.name || ""]);
}

module.exports = { prefill, dcfBlock, sizeLine, candidates, resolveLink, afterTrade, seedFollowThrough, outcome, outcomeMath, windowReturn, reviewDue, reviewDraft, writeReview };
