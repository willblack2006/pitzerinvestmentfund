// Pre-trade preview and gate, and the cash reconciliation check. Policy math reuses lib/metrics
// (NAV including cash, share classes combined for the position cap) and the same limits as
// portfolio.allocation(); the preview never writes.
const adb = require("./db");
const M = require("./metrics");
const rules = require("./tradeRules");
const { getSettings } = require("./settings");
const { latestPrices } = require("./prices");

const has = (v) => v !== null && v !== undefined;
const shown = (w) => Math.round(w * 10) / 10; // limits compare the weight as displayed (0.1%)
const round2 = (n) => Math.round(n * 100) / 100;

// Slow lookups (live quotes, sectors) done once, BEFORE any database transaction opens.
async function loadContext(symbols = []) {
  const { sectorsFor } = require("./portfolio");
  const held = (await adb.many("SELECT symbol FROM positions")).map((p) => p.symbol);
  const all = [...new Set([...held, ...symbols.filter(Boolean)])];
  const [live, sectors] = await Promise.all([latestPrices(all).catch(() => ({})), sectorsFor(all)]);
  return { live, sectors };
}

// Policy checks for one state of the fund. rows: [{symbol, value, sector}], weights in percent of NAV.
function evaluate(rows, cash, s) {
  const nav = rows.reduce((a, r) => a + r.value, 0) + cash;
  const wRows = rows.map((r) => ({ ...r, weight: nav > 0 ? (r.value / nav) * 100 : 0 }));
  const cashPct = nav > 0 ? (cash / nav) * 100 : 0;
  const sw = M.sectorWeights(wRows, { nav, cash });
  const checks = [];
  if (has(s.maxPositionPct)) for (const e of M.capExposures(wRows)) if (shown(e.weight) > s.maxPositionPct) checks.push({ rule: "Max position size", key: `pos:${e.label}`, kind: "max", measure: e.weight, detail: `${e.label} would be ${e.weight.toFixed(1)}% of the fund (limit ${s.maxPositionPct}%).` });
  if (has(s.maxSectorPct)) for (const x of sw.sectors) if (x.checkable && shown((x.weight || 0) * 100) > s.maxSectorPct) checks.push({ rule: "Max sector weight", key: `sec:${x.sector}`, kind: "max", measure: x.weight * 100, detail: `${x.sector} would be ${(x.weight * 100).toFixed(1)}% of the fund (limit ${s.maxSectorPct}%).` });
  if (has(s.minCashPct) && shown(cashPct) < s.minCashPct) checks.push({ rule: "Minimum cash", key: "cash", kind: "min", measure: cashPct, detail: `Cash would be ${cashPct.toFixed(1)}% (policy minimum ${s.minCashPct}%).` });
  if (has(s.maxPositions) && rows.length > s.maxPositions) checks.push({ rule: "Maximum holdings", key: "maxN", kind: "max", measure: rows.length, detail: `${rows.length} positions (policy maximum ${s.maxPositions}).` });
  if (has(s.minPositions) && rows.length < s.minPositions) checks.push({ rule: "Minimum holdings", key: "minN", kind: "min", measure: rows.length, detail: `${rows.length} positions (policy minimum ${s.minPositions}).` });
  if (cash < -0.005) checks.push({ rule: "Not enough cash", key: "negcash", kind: "max", measure: -cash, detail: `Cash would be negative (${round2(cash)}). Record a deposit first if money came in.` });
  return { nav, wRows, cashPct, sw, checks };
}

// What a trade would do, without writing. `t` is a validated-shape transaction.
async function previewTrade(t, ctx) {
  const [stored, s] = await Promise.all([adb.many("SELECT * FROM positions"), getSettings()]);
  const sectorOf = (sym) => ctx.sectors?.[sym]?.sector || "Unclassified";
  const v = M.valuation(stored, ctx.live || {}, { cash: s.cash });
  const before = v.rows.map((r) => ({ symbol: r.symbol, shares: r.shares, price: r.price, value: r.value, sector: sectorOf(r.symbol) }));
  const cashAfter = s.cash + rules.cashEffect(t);
  const trade = t.type === "buy" || t.type === "sell";
  let after = before;
  const cur = trade ? before.find((r) => r.symbol === t.symbol) : null;
  const sharesBefore = cur?.shares || 0;
  const sharesAfter = trade ? Math.max(0, sharesBefore + (t.type === "buy" ? t.shares : -t.shares)) : null;
  // Shares (existing and new) are valued at the market price; the trade price only moves cash
  // (cashEffect). Valuing the whole line at the trade price made phantom NAV and skewed the cap
  // and weight checks. The trade price stands in only when there is no market price.
  let tradeVsMarket = 0;
  if (trade) {
    const live = ctx.live?.[t.symbol]?.price;
    const mkt = cur?.price > 0 ? cur.price : live > 0 ? live : null;
    const price = mkt ?? (t.price > 0 ? t.price : 0);
    if (mkt && t.price > 0) tradeVsMarket = t.type === "buy" ? t.shares * (mkt - t.price) : t.shares * (t.price - mkt);
    const rest = before.filter((r) => r.symbol !== t.symbol);
    after = sharesAfter > 1e-9 ? [...rest, { symbol: t.symbol, shares: sharesAfter, price, value: sharesAfter * price, sector: sectorOf(t.symbol) }] : rest;
  }
  const b = evaluate(before, s.cash, s), a = evaluate(after, cashAfter, s);
  // A check gates the trade when it is new, or the trade makes an existing breach worse.
  const checks = a.checks.map((c) => {
    const prev = b.checks.find((x) => x.key === c.key);
    const worse = !prev || (c.kind === "max" ? c.measure > prev.measure + 0.05 : c.measure < prev.measure - 0.05);
    return { level: "breach", rule: c.rule, detail: c.detail, worse };
  });
  const wOf = (ev, sym) => M.capExposures(ev.wRows).find((e) => e.symbols.includes(sym))?.weight ?? 0;
  const secName = trade ? sectorOf(t.symbol) : null;
  const secW = (ev) => (ev.sw.sectors.find((x) => x.sector === secName)?.weight || 0) * 100;
  return {
    type: t.type, symbol: t.symbol || null, date: t.date,
    cash: { before: round2(s.cash), after: round2(cashAfter) },
    cashPct: { before: b.cashPct, after: a.cashPct, min: s.minCashPct ?? null },
    shares: trade ? { before: sharesBefore, after: sharesAfter } : null,
    weight: trade ? { before: wOf(b, t.symbol), after: wOf(a, t.symbol), limit: s.maxPositionPct ?? null } : null,
    sector: trade ? { name: secName, before: secW(b), after: secW(a), limit: s.maxSectorPct ?? null } : null,
    positions: { before: before.length, after: after.length, max: s.maxPositions ?? null },
    nav: { before: b.nav, after: a.nav },
    tradeVsMarket: round2(tradeVsMarket), // + = the trade price is in the fund's favour vs the latest price
    checks, breaches: checks.filter((c) => c.worse),
  };
}

// An approved or executed pitch for a buy of this symbol (the explicit pitchId if it qualifies).
async function findPitch(t, q = adb) {
  if (t.type !== "buy") return null;
  const ok = "status IN ('approved','executed') AND direction IN ('buy','add')";
  if (t.pitchId) {
    const p = await q.one(`SELECT id, status, direction, title FROM pitches WHERE id = ? AND symbol = ? AND ${ok}`, [t.pitchId, t.symbol]);
    if (p) return p;
  }
  return q.one(`SELECT id, status, direction, title FROM pitches WHERE symbol = ? AND ${ok} ORDER BY CASE status WHEN 'approved' THEN 0 ELSE 1 END, id DESC`, [t.symbol]);
}

// Reasons the pre-trade gate would stop this trade (empty = clear). Sells, dividends and cash
// movements aren't pitch-gated; only buys need an approved pitch.
function gateReasons(t, pitch, preview) {
  const reasons = [];
  if (t.type === "buy" && !pitch) reasons.push({ code: "no_pitch", text: `No approved pitch for ${t.symbol}. The club votes on a buy before the fund makes it.` });
  if (t.type === "buy" || t.type === "sell") for (const c of preview.breaches) reasons.push({ code: "policy", text: `${c.rule}: ${c.detail}` });
  return reasons;
}

// Makes a `gate(q, t)` for recordTransaction/recordMany: throws 409 (code gate_blocked) unless clear,
// or an admin gave an override reason. Stamps the pitch id on the entry. `ctx` from loadContext().
// `log` receives { t, reasons, reason } for each overridden entry (the route writes activity_log).
const gateMode = () => (String(process.env.TRADE_GATE || "").toLowerCase() === "block" ? "block" : "warn");

function makeGate({ ctx, isAdmin, overrideReason = "", log }) {
  const reason = String(overrideReason || "").trim().slice(0, 500);
  return async (q, t) => {
    if (t.type !== "buy" && t.type !== "sell") return;
    // The link: an explicit choice (checked), else the one pitch that fits. Several candidates and no choice: unlinked.
    t.pitchId = await require("./pitchLifecycle").resolveLink(t, q);
    const [pitch, preview] = await Promise.all([findPitch(t, q), previewTrade(t, ctx)]);
    const reasons = gateReasons(t, pitch, preview);
    if (!reasons.length) return;
    if (isAdmin && reason.length >= 3) { log?.({ t: { ...t }, reasons, reason }); return; }
    // Warn-only (the default, Will 2026-12-09): the trade is recorded, the warnings are shown in the preview
    // and kept in the activity log. TRADE_GATE=block restores blocking with an admin override.
    if (gateMode() === "warn") { log?.({ t: { ...t }, reasons, reason: reason || "Recorded with pre-trade gate warnings (warn-only mode)." }); return; }
    throw Object.assign(new Error(isAdmin
      ? "The pre-trade gate stopped this trade. Enter an override reason to record it anyway."
      : "The pre-trade gate stopped this trade. Only an admin can override it, with a reason."),
    { status: 409, code: "gate_blocked", reasons, canOverride: !!isAdmin });
  };
}

// ---- Reconcile cash (N-07) ----
// The ledger can't re-derive cash on its own (cash was set by hand before it existed). So: take the
// last manual cash setting from activity_log (settings.update with a cash value), add the cash effect
// of every ledger entry recorded since, and compare with the stored cash.
async function reconcileCash() {
  const s = await getSettings();
  const rows = await adb.many("SELECT detail, at FROM activity_log WHERE action = 'settings.update' ORDER BY id DESC LIMIT 50");
  let base = null;
  for (const r of rows) {
    let d; try { d = JSON.parse(r.detail); } catch { continue; }
    if (Number.isFinite(d?.cash)) { base = { cash: d.cash, at: r.at, ledgerTxId: Number.isFinite(d.ledgerTxId) ? d.ledgerTxId : null }; break; }
  }
  if (!base) return { available: false, stored: s.cash, reason: "No manual cash balance on record. Set the cash balance once (Settings) and this check starts from it." };
  const txs = base.ledgerTxId !== null
    ? await adb.many("SELECT * FROM transactions WHERE id > ?", [base.ledgerTxId])
    : await adb.many("SELECT * FROM transactions WHERE createdAt >= ?", [base.at]); // older log rows
  return compareCash(base, txs, s.cash);
}

// Pure: baseline {cash, at}, the ledger entries since, and the stored cash.
function compareCash(base, txs, stored) {
  const net = txs.reduce((a, t) => a + rules.cashEffect(t), 0);
  const expected = round2(base.cash + net);
  const difference = round2(stored - expected);
  return { available: true, baseline: base, entriesSince: txs.length, ledgerChange: round2(net), expected, stored, difference, matches: Math.abs(difference) < 0.01 };
}

module.exports = { loadContext, previewTrade, findPitch, gateReasons, makeGate, reconcileCash, compareCash, evaluate };
