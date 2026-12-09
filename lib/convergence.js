// FD-15 smart-money convergence: tickers where insiders, Congress and 13F filers moved the same way. Each
// source gets one vote per ticker and direction: insiders and Congress by net open-market buys vs sells in the
// window (by filing date, when the public could know), 13F by the latest quarter's buyer/seller balance across
// filers. A ticker is listed when at least two sources agree. Congress rows are licensed "internal": this is
// only served to signed-in members and never in a public export. Weak evidence by itself; shown as a lead.
const adb = require("./db");

const DAY = 864e5;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const THIRTEENF_MIN_FILERS = 5;   // buyers + sellers needed before 13F gets a vote
const THIRTEENF_MIN_NET = 0.15;   // |buyers - sellers| / (buyers + sellers)

// events: alt_events rows { ticker, kind: insider|congress, direction, actor, amount, event_date, filed_date, url, license }.
// thirteenf: [{ symbol, period, buyers, sellers, netPct, reported }] for the current quarter.
function converge({ events = [], thirteenf = [], minSources = 2 } = {}) {
  const by = new Map();
  const get = (t) => { if (!by.has(t)) by.set(t, { symbol: t, sources: {}, evidence: [] }); return by.get(t); };
  for (const e of events) {
    if (!e.ticker || (e.kind !== "insider" && e.kind !== "congress") || (e.direction !== "buy" && e.direction !== "sell")) continue;
    const row = get(e.ticker), s = (row.sources[e.kind] ||= { buys: 0, sells: 0, buyUsd: 0, sellUsd: 0, actors: new Set() });
    if (e.direction === "buy") { s.buys++; s.buyUsd += e.amount || 0; } else { s.sells++; s.sellUsd += e.amount || 0; }
    if (e.actor) s.actors.add(e.actor);
    row.evidence.push({ source: e.kind, direction: e.direction, actor: e.actor || null, amountUsd: e.amount ?? null, date: e.filed_date || e.event_date || null, tradeDate: e.event_date || null, url: e.url || null, license: e.license });
  }
  for (const t of thirteenf) {
    if (!t.symbol || !(t.buyers + t.sellers >= THIRTEENF_MIN_FILERS) || t.netPct == null) continue;
    const row = get(t.symbol);
    row.sources.thirteenf = { buyers: t.buyers, sellers: t.sellers, netPct: t.netPct, reported: t.reported, period: t.period };
    row.evidence.push({ source: "thirteenf", direction: t.netPct > 0 ? "buy" : "sell", actor: `${t.buyers} filers added, ${t.sellers} cut`, amountUsd: null, date: t.period || null, tradeDate: null, url: null, license: "redistributable" });
  }
  const votes = (row) => {
    const v = {};
    for (const [k, s] of Object.entries(row.sources)) {
      let d = null;
      if (k === "thirteenf") d = Math.abs(s.netPct) >= THIRTEENF_MIN_NET ? (s.netPct > 0 ? "buy" : "sell") : null;
      else d = s.buys > s.sells ? "buy" : s.sells > s.buys ? "sell" : null;
      if (d) v[k] = d;
    }
    return v;
  };
  const out = [];
  for (const row of by.values()) {
    const v = votes(row);
    for (const dir of ["buy", "sell"]) {
      const agree = Object.keys(v).filter((k) => v[k] === dir);
      if (agree.length < minSources) continue;
      const against = Object.keys(v).filter((k) => v[k] !== dir);
      const actors = agree.reduce((n, k) => n + (k === "thirteenf" ? 0 : row.sources[k].actors.size), 0);
      const evidence = row.evidence.filter((e) => agree.includes(e.source) && e.direction === dir).sort((a, b) => String(b.date).localeCompare(String(a.date)));
      out.push({
        symbol: row.symbol, direction: dir, sources: agree, against, score: agree.length * 100 + actors * 5 + (against.length ? -50 : 0),
        actors, evidence: evidence.slice(0, 12), internalEvidence: evidence.some((e) => e.license === "internal"),
        summary: agree.map((k) => ({ insider: "insiders", congress: "Congress", thirteenf: "13F filers" })[k]).join(" + ") + (dir === "buy" ? " buying" : " selling"),
      });
    }
  }
  return out.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
}

async function build({ days = 90, now = Date.now(), minSources = 2 } = {}) {
  const win = Math.max(7, Math.min(180, Number(days) || 90));
  const since = iso(now - win * DAY);
  const events = await adb.many(`SELECT ticker, kind, direction, actor, amount, event_date, filed_date, url, license FROM alt_events
    WHERE kind IN ('insider', 'congress') AND filed_date >= ? AND ticker IS NOT NULL AND direction IS NOT NULL ORDER BY filed_date DESC LIMIT 20000`, [since]).catch(() => []);
  let thirteenf = [], season = null, thirteenfNote = null;
  try {
    const t = await require("./thirteenFLive").breadthTable();
    season = t.season?.period || null;
    thirteenf = t.rows.filter((r) => r.tracked && r.now).map((r) => ({ symbol: r.symbol, period: season, buyers: r.now.buyers, sellers: r.now.sellers, netPct: r.now.netPct, reported: r.now.reported }));
  } catch (e) { thirteenfNote = "13F changes could not be loaded, so only insiders and Congress were compared."; }
  const rows = converge({ events, thirteenf, minSources });
  return {
    windowDays: win, since, asOf: new Date(now).toISOString(), rows, counts: { events: events.length, thirteenfTickers: thirteenf.length },
    notes: [
      "Insiders and Congress are counted by filing date inside the window. 13F is the latest quarter's buyer and seller balance, not limited to the window.",
      "Congress trades are disclosed up to 45 days late and show no average edge in studies. Treat a match as a lead to research, not a signal to trade.",
      ...(thirteenfNote ? [thirteenfNote] : []),
    ],
    sources: [{ key: "insider", label: "SEC Form 4" }, { key: "congress", label: "House and Senate disclosures (members only)" }, { key: "thirteenf", label: season ? `SEC 13F for ${season}` : "SEC 13F" }],
  };
}

module.exports = { converge, build };
