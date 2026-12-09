// E3 (FD-9, FD-19, FD-14): what changed on the stored screen data.
//  - Saved-screen membership: each run screens the stored universe with every saved screen's filters and compares
//    with the set it stored last time. Names that enter or leave become events (screen_view_events) and a bell
//    notification for members who switched "alert me" on for that screen. The first run for a screen only records its
//    starting set, so nothing is reported for history we never saw ("tracked since" is shown).
//  - Weekly "what changed": those events for the last 7 days plus the biggest moves in the fields screen_history keeps
//    per day (price, P/E, market cap, volume, and implied trailing EPS = price / P/E) for holdings.
//  - Revision heatmap: screen_history holds no analyst estimates or targets, so this shows the change in implied
//    trailing EPS and P/E instead, and says so.
// Runs inside the existing job registry (job "screen:watch", with its job lock); no timer of its own.
const adb = require("./db");
const screen = require("./data/screen");
const { canExpose } = require("./data/license");
const { notify } = require("./notify");

const MAX_TRACKED = 1500;   // a screen matching more names than this is too broad to alert on
const LEGACY = ["marketCap", "sector", "peMax", "dividendYieldMin", "avgVolumeMin", "priceMin", "exchange"];
const keep = (r) => canExpose(r, "members");
const day = (d) => d.toISOString().slice(0, 10);
const addDays = (iso, n) => day(new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5));
const inList = (a) => a.map(() => "?").join(",");

// The history table keeps only these per stock per day. Everything else exists for the latest pull only.
const HISTORY_FIELDS = [
  { key: "price", label: "Price", col: "price" },
  { key: "pe", label: "P/E", col: "pe" },
  { key: "marketCap", label: "Market cap", col: "market_cap" },
  { key: "volume", label: "Volume", col: "volume" },
  { key: "changePct", label: "Daily change", col: "change_pct" },
];
const COVERAGE = "Per-day history is stored for price, P/E, market cap, volume and daily change only. Analyst targets, ratings, ownership and short interest are kept for the latest pull, so their changes can't be shown.";

// A saved view's stored filters ({ f: ["pe:max:20"], marketCap, ... }) as registry filters.
function viewFilters(raw) {
  let f = raw;
  if (typeof raw === "string") { try { f = JSON.parse(raw || "{}"); } catch { f = {}; } }
  f = f && typeof f === "object" ? f : {};
  const legacy = Object.fromEntries(LEGACY.filter((k) => f[k] != null && f[k] !== "").map((k) => [k, f[k]]));
  const { filters, errors } = screen.parseFilters([...screen.fromLegacy(legacy), ...[].concat(f.f || []).map(screen.fromParam)]);
  return { filters, errors, sort: f.sort || null };
}

// ---- FD-9: membership tracking ----
// Returns { views, baselined, changed, events: [{ viewId, name, entered: [], exited: [] }], asOf }.
async function evaluateViews() {
  const probe = await screen.runScreen({ filters: [], limit: 1, keep });
  if (!probe.total || !probe.as_of) return { views: 0, baselined: 0, changed: 0, events: [], skipped: "no stored universe" };
  const today = String(probe.as_of).slice(0, 10);   // dated by the data, not by the clock
  const views = await adb.many("SELECT id, name, filters FROM screen_views ORDER BY id");
  const out = { views: views.length, baselined: 0, changed: 0, events: [], asOf: today };
  for (const v of views) {
    const { filters, errors } = viewFilters(v.filters);
    const state = await adb.one("SELECT baselined_day, last_day FROM screen_view_state WHERE view_id = ?", [v.id]);
    if (!filters.length || errors.length) continue;
    const res = await screen.runScreen({ filters, limit: MAX_TRACKED + 1, keep });
    if (res.matched > MAX_TRACKED) {
      await adb.run(`INSERT INTO screen_view_state (view_id, baselined_day, last_day, matched, skipped) VALUES (?, ?, ?, ?, 'too broad')
        ON CONFLICT (view_id) DO UPDATE SET last_day = excluded.last_day, matched = excluded.matched, skipped = 'too broad'`, [v.id, today, today, res.matched]);
      await adb.run("DELETE FROM screen_view_members WHERE view_id = ?", [v.id]);
      continue;
    }
    const cur = new Set(res.rows.map((r) => r.symbol));
    const prev = new Set((await adb.many("SELECT symbol FROM screen_view_members WHERE view_id = ?", [v.id])).map((r) => r.symbol));
    const first = !state || state.skipped;
    const entered = first ? [] : [...cur].filter((s) => !prev.has(s)).sort();
    const exited = first ? [] : [...prev].filter((s) => !cur.has(s)).sort();
    await adb.tx(async (t) => {
      for (const s of entered) {
        await t.run("INSERT INTO screen_view_members (view_id, symbol, since_day) VALUES (?, ?, ?) ON CONFLICT (view_id, symbol) DO NOTHING", [v.id, s, today]);
        await t.run("INSERT INTO screen_view_events (view_id, symbol, kind, day) VALUES (?, ?, 'enter', ?)", [v.id, s, today]);
      }
      for (const s of exited) {
        await t.run("DELETE FROM screen_view_members WHERE view_id = ? AND symbol = ?", [v.id, s]);
        await t.run("INSERT INTO screen_view_events (view_id, symbol, kind, day) VALUES (?, ?, 'exit', ?)", [v.id, s, today]);
      }
      if (first) {
        await t.run("DELETE FROM screen_view_members WHERE view_id = ?", [v.id]);
        for (const s of cur) await t.run("INSERT INTO screen_view_members (view_id, symbol, since_day) VALUES (?, ?, ?)", [v.id, s, today]);
      }
      await t.run(`INSERT INTO screen_view_state (view_id, baselined_day, last_day, matched, skipped) VALUES (?, ?, ?, ?, NULL)
        ON CONFLICT (view_id) DO UPDATE SET last_day = excluded.last_day, matched = excluded.matched, skipped = NULL${state?.skipped ? ", baselined_day = excluded.baselined_day" : ""}`, [v.id, today, today, cur.size]);
    });
    if (first) out.baselined++;
    if (entered.length || exited.length) { out.changed++; out.events.push({ viewId: v.id, name: v.name, entered, exited }); }
  }
  return out;
}

const list = (a, n = 5) => `${a.slice(0, n).join(", ")}${a.length > n ? ` +${a.length - n} more` : ""}`;

// One notification per member per run, covering every screen they watch that changed.
async function notifyWatchers(events) {
  if (!events.length) return 0;
  const watchers = await adb.many(`SELECT w.view_id AS viewId, w.member_id AS memberId FROM screen_watch w JOIN members m ON m.id = w.member_id
    WHERE m.active = 1 AND w.view_id IN (${inList(events)})`, events.map((e) => e.viewId));
  const byMember = new Map();
  for (const w of watchers) (byMember.get(w.memberId) || byMember.set(w.memberId, []).get(w.memberId)).push(w.viewId);
  let sent = 0;
  for (const [memberId, viewIds] of byMember) {
    const mine = events.filter((e) => viewIds.includes(e.viewId));
    const lines = mine.map((e) => `${e.name}: ${[e.entered.length ? `in ${list(e.entered)}` : "", e.exited.length ? `out ${list(e.exited)}` : ""].filter(Boolean).join("; ")}`);
    const n = mine.reduce((s, e) => s + e.entered.length + e.exited.length, 0);
    const title = mine.length === 1 && n === 1 ? `${mine[0].entered[0] || mine[0].exited[0]} ${mine[0].entered.length ? "entered" : "left"} ${mine[0].name}` : `${n} changes in your watched screens`;
    await notify([memberId], { type: "screenAlert", title, body: lines.slice(0, 6).join("\n"), link: "#/screen-watch" });
    sent++;
  }
  return sent;
}

// ---- Field moves from screen_history ----
const pctChange = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b > 0 ? (b / a - 1) * 100 : null);

// Rows per symbol, oldest first, with implied trailing EPS (price / P/E, only when both are positive).
async function seriesFor(symbols, sinceDay) {
  if (!symbols.length) return new Map();
  const rows = await adb.many(`SELECT symbol, day, price, pe, market_cap AS marketCap, volume, change_pct AS changePct FROM screen_history
    WHERE symbol IN (${inList(symbols)}) AND day >= ? ORDER BY symbol, day`, [...symbols, sinceDay]);
  const m = new Map();
  for (const r of rows) {
    r.impliedEps = r.price > 0 && r.pe > 0 ? r.price / r.pe : null;
    (m.get(r.symbol) || m.set(r.symbol, []).get(r.symbol)).push(r);
  }
  return m;
}
// The stored row on or before `d`, but never one more than 5 days older (a long weekend is fine, a gap in history is not).
const atOrBefore = (rows, d) => { let hit = null; for (const r of rows) { if (r.day <= d) hit = r; else break; } return hit && hit.day >= addDays(d, -5) ? hit : null; };

const MOVE_FIELDS = [["price", "Price"], ["pe", "P/E"], ["marketCap", "Market cap"], ["volume", "Volume"], ["impliedEps", "Implied trailing EPS"]];

// Changes of each stored field over `days`, per symbol. Needs a row on or before the start date and one near the end.
function fieldMoves(series, days) {
  const out = [];
  for (const [symbol, rows] of series) {
    const last = rows[rows.length - 1];
    const base = atOrBefore(rows, addDays(last.day, -days));
    if (!base || base.day === last.day) continue;
    for (const [key, label] of MOVE_FIELDS) {
      const pct = pctChange(base[key], last[key]);
      if (pct !== null) out.push({ symbol, field: key, label, from: base[key], to: last[key], fromDay: base.day, toDay: last.day, changePct: pct });
    }
  }
  return out.sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct));
}

async function trackedSymbols() {
  return [...new Set([...(await adb.many("SELECT symbol FROM positions")), ...(await adb.many("SELECT symbol FROM watchlist"))].map((r) => r.symbol))];
}
async function heldSymbols() { return (await adb.many("SELECT symbol FROM positions")).map((r) => r.symbol); }

// ---- FD-19: the weekly "what changed" ----
async function weeklyChanges({ memberId = null, days = 7, topMoves = 12 } = {}) {
  days = Math.min(Math.max(Math.floor(Number(days)) || 7, 1), 60);
  const latest = (await adb.one("SELECT MAX(day) AS d FROM screen_history"))?.d || null;
  const since = latest ? addDays(latest, -days) : null;
  const views = await adb.many("SELECT v.id, v.name, v.owner_id AS ownerId, m.name AS author FROM screen_views v LEFT JOIN members m ON m.id = v.owner_id ORDER BY v.name");
  const states = new Map((await adb.many("SELECT view_id AS viewId, baselined_day AS baselinedDay, last_day AS lastDay, matched, skipped FROM screen_view_state")).map((r) => [r.viewId, r]));
  const watching = new Set(memberId == null ? [] : (await adb.many("SELECT view_id AS viewId FROM screen_watch WHERE member_id = ?", [memberId])).map((r) => r.viewId));
  const events = since ? await adb.many("SELECT view_id AS viewId, symbol, kind, day FROM screen_view_events WHERE day > ? ORDER BY day, symbol", [since]) : [];
  const screens = views.map((v) => {
    const st = states.get(v.id) || null;
    const ev = events.filter((e) => e.viewId === v.id);
    return {
      id: v.id, name: v.name, author: v.author, watching: watching.has(v.id), trackedSince: st?.baselinedDay || null, lastChecked: st?.lastDay || null,
      matched: st?.skipped ? null : st?.matched ?? null, note: st?.skipped ? "Too broad to track: it matches over 1,500 stocks. Add a filter." : !st ? "Not checked yet. The first check records the starting list; changes show from then on." : null,
      entered: ev.filter((e) => e.kind === "enter").map((e) => ({ symbol: e.symbol, day: e.day })),
      exited: ev.filter((e) => e.kind === "exit").map((e) => ({ symbol: e.symbol, day: e.day })),
    };
  });
  const held = await heldSymbols();
  const series = await seriesFor(held, addDays(latest || day(new Date()), -days - 10));
  const moves = fieldMoves(series, days);
  const heldWithMoves = new Set(moves.map((m) => m.symbol));
  const asOf = latest;
  return {
    days, since, asOf, screens, holdingMoves: moves.slice(0, topMoves), holdingsCovered: heldWithMoves.size, holdingsTotal: held.length,
    coverage: COVERAGE,
    state: !latest ? "empty" : "ok",
    note: !latest ? "No stored market history yet. The nightly Finviz pull creates it." : null,
  };
}

// ISO week key, so the feed item is posted once a week.
function weekKey(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dow);
  const y = t.getUTCFullYear();
  return `${y}-W${String(Math.ceil(((t - Date.UTC(y, 0, 1)) / 864e5 + 1) / 7)).padStart(2, "0")}`;
}

// Friday evening (UTC) through Sunday, once per ISO week, and only when there is something to say.
async function postWeekly({ now = new Date(), force = false } = {}) {
  const dow = now.getUTCDay();
  if (!force && !((dow === 5 && now.getUTCHours() >= 22) || dow === 6 || dow === 0)) return null;
  const key = `screen_weekly:${weekKey(now)}`;
  if (await adb.one("SELECT 1 AS x FROM fund_alert_log WHERE key = ?", [key])) return null;
  const w = await weeklyChanges({});
  const changed = w.screens.filter((s) => s.entered.length || s.exited.length);
  if (!changed.length && !w.holdingMoves.length) return null;
  await adb.run("INSERT INTO fund_alert_log (key, created_at) VALUES (?, ?) ON CONFLICT (key) DO NOTHING", [key, now.toISOString()]);
  const n = changed.reduce((s, c) => s + c.entered.length + c.exited.length, 0);
  const top = w.holdingMoves[0];
  const parts = [];
  if (changed.length) parts.push(`${n} entries and exits across ${changed.length} saved screen${changed.length === 1 ? "" : "s"}`);
  if (top) parts.push(`biggest holding move: ${top.symbol} ${top.label.toLowerCase()} ${top.changePct >= 0 ? "+" : "−"}${Math.abs(top.changePct).toFixed(1)}%`);
  const summary = [...changed.slice(0, 5).map((c) => `${c.name}: ${[c.entered.length ? `in ${list(c.entered.map((e) => e.symbol))}` : "", c.exited.length ? `out ${list(c.exited.map((e) => e.symbol))}` : ""].filter(Boolean).join("; ")}`),
    ...w.holdingMoves.slice(0, 3).map((m) => `${m.symbol} ${m.label.toLowerCase()} ${m.changePct >= 0 ? "+" : "−"}${Math.abs(m.changePct).toFixed(1)}% since ${m.fromDay}`)].join("\n");
  const id = await require("./feed/activity").post({ kind: "screen_weekly", actorType: "system", importance: "low", title: `This week on the screens: ${parts.join("; ")}`, body: { summary, link: "#/screen-watch", asOf: w.asOf } });
  return id;
}

// ---- FD-14: heatmap of changes in the stored estimate-like fields ----
async function revisionHeatmap({ scope = "holdings" } = {}) {
  const symbols = scope === "watchlist" ? await trackedSymbols() : await heldSymbols();
  const latest = (await adb.one("SELECT MAX(day) AS d FROM screen_history"))?.d || null;
  const windows = [7, 30, 90];
  const series = latest ? await seriesFor(symbols, addDays(latest, -100)) : new Map();
  const rows = symbols.sort().map((symbol) => {
    const s = series.get(symbol) || [];
    const last = s[s.length - 1] || null;
    const cell = (key, d) => {
      if (!last) return null;
      const base = atOrBefore(s, addDays(last.day, -d));
      if (!base || base.day === last.day) return null;
      const pct = pctChange(base[key], last[key]);
      return pct === null ? null : { pct, from: base[key], to: last[key], fromDay: base.day };
    };
    return { symbol, asOf: last?.day || null, days: s.length, eps: Object.fromEntries(windows.map((d) => [d, cell("impliedEps", d)])), pe: Object.fromEntries(windows.map((d) => [d, cell("pe", d)])) };
  });
  rows.sort((a, b) => Math.abs(b.eps[30]?.pct ?? -1) - Math.abs(a.eps[30]?.pct ?? -1));
  return {
    scope, windows, rows, asOf: latest,
    method: "Implied trailing EPS = price divided by P/E on each stored day. It moves when a company reports, so it shows reported earnings changes, not analyst estimate or target revisions.",
    available: HISTORY_FIELDS.map((f) => f.label), analystRevisions: "Analyst estimate and target history is not stored by the nightly pull. Per-stock estimate revisions are on each research page.",
    state: !latest ? "empty" : rows.length ? "ok" : "no_symbols",
  };
}

// ---- Membership list and the member's own toggles ----
async function setWatch(viewId, memberId, on) {
  if (!(await adb.one("SELECT id FROM screen_views WHERE id = ?", [viewId]))) throw Object.assign(new Error("No such saved screen."), { status: 404 });
  if (on) await adb.run("INSERT INTO screen_watch (view_id, member_id) VALUES (?, ?) ON CONFLICT (view_id, member_id) DO NOTHING", [viewId, memberId]);
  else await adb.run("DELETE FROM screen_watch WHERE view_id = ? AND member_id = ?", [viewId, memberId]);
  return { viewId, watching: !!on };
}

async function run() {
  const r = await evaluateViews();
  const sent = await notifyWatchers(r.events);
  const field = await require("./fieldAlerts").evaluate();
  const weekly = await postWeekly().catch((err) => { console.error("[screen:watch] weekly post failed:", err.message); return null; });
  return { ...r, notified: sent, fieldAlerts: field, weeklyPosted: !!weekly };
}

function schedule() {
  if (process.env.COLLECTORS === "off") return;
  require("./platform/jobs").register("screen:watch", { everyMs: 2 * 60 * 60 * 1000, delayMs: 15 * 60 * 1000, fn: () => run() });
}

module.exports = { run, schedule, evaluateViews, notifyWatchers, weeklyChanges, postWeekly, revisionHeatmap, setWatch, viewFilters, fieldMoves, seriesFor, weekKey, HISTORY_FIELDS, COVERAGE, MAX_TRACKED };
