// Fund alerts from stored data (no live quotes): a big move or volume spike on a holding or watchlist name in the last
// stored market pull, and new material filings, tender offers, 5% holder filings or sizeable insider trades on held
// names. One notification per run lists everything new (Will's rule: every alert must be worth opening), and each item
// alerts once (fund_alert_log).
const adb = require("./db");
const { notify } = require("./notify");

const HELD_MOVE_PCT = 5, WATCH_MOVE_PCT = 8, VOLUME_MULTIPLE = 3, VOLUME_MIN_MOVE_PCT = 2, INSIDER_MIN_USD = 250000;
// avgVolume is shares since the Finviz thousands fix; a ratio past this is a units problem, not a real spike.
const VOLUME_MAX_RATIO = 50;
const MAX_LINES = 6, MAX_AGE_DAYS = 2;
const day = (d) => d.toISOString().slice(0, 10);

async function candidates({ now }) {
  const owned = new Set((await adb.many("SELECT symbol FROM positions")).map((r) => r.symbol));
  const watched = new Set((await adb.many("SELECT symbol FROM watchlist")).map((r) => r.symbol));
  const scan = await require("./data/marketScan").scan();
  const out = [];
  const fresh = scan.as_of && now - Date.parse(scan.as_of) < MAX_AGE_DAYS * 864e5;
  if (fresh) {
    const today = day(now);
    for (const n of scan.names) {
      const abs = Math.abs(n.changePct ?? 0), held = owned.has(n.symbol);
      if (abs >= (held ? HELD_MOVE_PCT : WATCH_MOVE_PCT)) out.push({ key: `${today}:move:${n.symbol}`, symbol: n.symbol, line: `${n.symbol}${held ? "" : " (watchlist)"} ${n.move}` });
      else if (n.avgVolume && n.volume >= VOLUME_MULTIPLE * n.avgVolume && abs >= VOLUME_MIN_MOVE_PCT) {
        const ratio = n.volume / n.avgVolume;
        if (ratio > VOLUME_MAX_RATIO) { console.warn(`[fundAlerts] skipped volume alert for ${n.symbol}: ${ratio.toFixed(0)}x looks like a units error`); continue; }
        out.push({ key: `${today}:volume:${n.symbol}`, symbol: n.symbol, line: `${n.symbol} traded ${ratio.toFixed(1)} times its usual volume, ${n.move}` });
      }
    }
  }
  if (owned.size) {
    const since = day(new Date(now.getTime() - 2 * 864e5)), held = [...owned];
    try {
      const rows = await adb.many(`SELECT id, ticker, kind, title, amount, filed_date AS filedDate FROM alt_events
        WHERE ticker IN (${held.map(() => "?").join(",")}) AND kind IN ('material','deal','stake','insider') AND filed_date >= ? ORDER BY id`, [...held, since]);
      for (const e of rows) {
        if (e.kind === "insider" && !(Math.abs(e.amount || 0) >= INSIDER_MIN_USD)) continue;
        out.push({ key: `event:${e.id}`, symbol: e.ticker, line: `${e.ticker}: ${e.title}` });
      }
    } catch (err) { if (!/no such table|does not exist/i.test(String(err.message))) throw err; }
  }
  return out;
}

// Returns the lines it sent (empty when nothing new).
async function run({ now = new Date() } = {}) {
  const fresh = [];
  for (const c of await candidates({ now })) {
    if (await adb.one("SELECT 1 AS x FROM fund_alert_log WHERE key = ?", [c.key])) continue;
    fresh.push(c);
  }
  if (!fresh.length) return [];
  for (const c of fresh) await adb.run("INSERT INTO fund_alert_log (key, created_at) VALUES (?, ?) ON CONFLICT (key) DO NOTHING", [c.key, now.toISOString()]);
  await adb.run("DELETE FROM fund_alert_log WHERE created_at < ?", [new Date(now.getTime() - 30 * 864e5).toISOString()]);
  const lines = fresh.map((c) => c.line);
  const shown = lines.slice(0, MAX_LINES);
  const body = `${shown.join("\n")}${lines.length > shown.length ? `\n+ ${lines.length - shown.length} more` : ""}`;
  await notify("all", { type: "fundAlert", title: lines.length === 1 ? lines[0].slice(0, 80) : `${lines.length} things moved on the fund's names`, body, link: "#/briefing" });
  return lines;
}

function schedule() {
  if (process.env.COLLECTORS === "off") return;
  require("./platform/jobs").register("fund:alerts", { everyMs: 60 * 60 * 1000, delayMs: 20 * 60 * 1000, fn: () => run() });
}

module.exports = { run, schedule, candidates };
