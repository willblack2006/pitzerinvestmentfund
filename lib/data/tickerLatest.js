// "Latest on this stock" for a ticker page, from stored data only: recent filings, insider and congress events, and
// the headlines of the agents' own briefs, each with a link to its source or run.
const adb = require("../db");

const BRIEF_WORKFLOWS = ["filing_flash", "earnings_flash", "earnings_preview", "thesis_check", "red_team"];
const day = (d) => d.toISOString().slice(0, 10);

// Finviz headlines and insider trades for one stock, cached for 15 minutes; empty when there is no key or the export fails.
const cache = new Map();
async function finvizExtras(symbol, { fetchImpl } = {}) {
  const finviz = require("./finviz");
  if (!finviz.configured()) return { headlines: [], insiders: [] };
  const hit = cache.get(symbol);
  if (hit && Date.now() - hit.at < 15 * 60 * 1000) return hit.value;
  const [headlines, insiders] = await Promise.all([
    finviz.news({ view: 3, symbol, limit: 5 }, { fetchImpl }).catch(() => []),
    finviz.insiders({ symbol, limit: 5 }, { fetchImpl }).catch(() => []),
  ]);
  const value = { headlines, insiders };
  cache.set(symbol, { at: Date.now(), value });
  return value;
}

async function tickerLatest(symbol, { now = new Date(), days = 60, fetchImpl } = {}) {
  let events = [];
  try {
    events = (await adb.many(`SELECT kind, title, actor, amount, direction, filed_date AS filedDate, url, source FROM alt_events
      WHERE ticker = ? AND filed_date >= ? ORDER BY filed_date DESC, id DESC LIMIT 8`, [symbol, day(new Date(now.getTime() - days * 864e5))]))
      .map((e) => ({ ...e, internal: e.source === "congress_ptr" }));
  } catch (err) { if (!/no such table|does not exist/i.test(String(err.message))) throw err; }
  const briefs = (await adb.many(`SELECT id, workflow, output, createdAt FROM agent_runs WHERE symbol = ? AND status = 'done'
    AND workflow IN (${BRIEF_WORKFLOWS.map(() => "?").join(",")}) ORDER BY id DESC LIMIT 4`, [symbol, ...BRIEF_WORKFLOWS]))
    .map((r) => {
      let o = {}; try { o = JSON.parse(r.output || "{}") || {}; } catch { /* leave empty */ }
      return { runId: r.id, workflow: r.workflow, headline: o.headline || o.title || (o.status ? `Thesis check: ${o.status}` : null), createdAt: r.createdAt, link: `#/agents/runs/${r.id}` };
    }).filter((b) => b.headline);
  return { events, briefs, ...(await finvizExtras(symbol, { fetchImpl })) };
}

module.exports = { tickerLatest, _resetCache: () => cache.clear() };
