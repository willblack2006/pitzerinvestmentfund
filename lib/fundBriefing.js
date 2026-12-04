// The daily Pitzer briefing: what moved in the fund's names, what new filings, insider trades and congress trades
// landed on them, and what is waiting for a decision. Code only (no model), every line from stored data, each with a
// link back to where it came from.
const adb = require("./db");

const DAY = 864e5;
const EVENT_KINDS = ["insider", "congress", "material", "stake", "deal", "offering"];
const sinceDay = (now, days) => new Date(now.getTime() - days * DAY).toISOString().slice(0, 10);

async function build({ now = new Date(), eventDays = 3 } = {}) {
  const owned = (await adb.many("SELECT symbol FROM positions")).map((r) => r.symbol);
  const watched = (await adb.many("SELECT symbol FROM watchlist")).map((r) => r.symbol);
  const tracked = [...new Set([...owned, ...watched])];

  const scan = await require("./data/marketScan").scan();
  const movers = scan.names.filter((n) => n.changePct != null && Math.abs(n.changePct) >= 2).map((n) => ({ ...n, link: `#/research/${encodeURIComponent(n.symbol)}` }));

  let events = [];
  if (tracked.length) {
    const marks = tracked.map(() => "?").join(",");
    const kinds = EVENT_KINDS.map(() => "?").join(",");
    try {
    events = (await adb.many(`SELECT ticker, kind, title, actor, amount, direction, filed_date AS filedDate, url, source FROM alt_events
      WHERE ticker IN (${marks}) AND kind IN (${kinds}) AND filed_date >= ? ORDER BY filed_date DESC, id DESC LIMIT 25`, [...tracked, ...EVENT_KINDS, sinceDay(now, eventDays)]))
      .map((e) => ({ ...e, owned: owned.includes(e.ticker), link: e.url || `#/research/${encodeURIComponent(e.ticker)}`, internal: e.source === "congress_ptr" }));
    } catch (err) { if (!/no such table|does not exist/i.test(String(err.message))) throw err; }   // SQLite makes the warehouse tables on first use
  }

  const pending = await require("./agents/proposals").list({ status: "pending", limit: 20 });
  const toVote = await adb.many("SELECT id, symbol, title FROM pitches WHERE status = 'voting' ORDER BY id DESC LIMIT 5");
  const failing = (scan.dataChecks?.failing || []).map((c) => c.name);

  return {
    asOf: scan.as_of || null, source: scan.source, stale: scan.stale, breadth: scan.breadth,
    movers, events,
    waiting: {
      proposals: pending.slice(0, 5).map((p) => ({ id: p.id, title: p.title, kind: p.kindLabel, link: "#/agents" })),
      proposalCount: pending.length,
      pitches: toVote.map((p) => ({ id: p.id, symbol: p.symbol, title: p.title, link: `#/pitches/${p.id}` })),
    },
    dataChecksFailing: failing, notInUniverse: scan.notInUniverse,
  };
}

module.exports = { build };
