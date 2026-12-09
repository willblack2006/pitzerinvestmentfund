// One events timeline per company (public-data rebuild plan, step 2.1). Every dataset that is a
// list of dated things happening to a company (SEC filings, insider trades, congress trades,
// contract awards, lobbying reports, patents, layoff notices) lands in one table, so the research
// page, agents and later the screener read them the same way.
//
// Two dates on every row: event_date (when it happened) and filed_date (when the public could
// know). Signals and backtests must use filed_date; congress trades are disclosed up to 45 days
// late, DoD contracts 90.
//
// Written against the async facade (lib/db) and portable SQL, so it moves to Postgres as is.
// Tables: SQLite has one (wh.alt_events, in the attached warehouse file). Postgres splits it by license:
// facts.events (redistributable) and app.events_internal (internal), read through the view app.alt_events.
// So put() writes the license-matched table on Postgres, and every read says plain `alt_events`.
const adb = require("../db");
const warehouse = require("../warehouse");

// One plain DDL string per object, so each can move to a Postgres migration file.
const DDL = [
  `CREATE TABLE IF NOT EXISTS wh.alt_events (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    source_id TEXT NOT NULL,
    cik TEXT,
    ticker TEXT,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    event_date TEXT,
    filed_date TEXT NOT NULL,
    actor TEXT,
    amount REAL,
    direction TEXT,
    url TEXT,
    payload_json TEXT,
    license TEXT NOT NULL DEFAULT 'redistributable',
    as_of TEXT NOT NULL,
    UNIQUE (source, source_id)
  )`,
  `CREATE INDEX IF NOT EXISTS wh.alt_events_by_ticker ON alt_events (ticker, filed_date)`,
  `CREATE INDEX IF NOT EXISTS wh.alt_events_by_kind ON alt_events (kind, filed_date)`,
];

// What each kind is called on the page (and which kinds exist). Collectors use these keys.
const KINDS = {
  earnings: "Earnings release",
  report: "Annual or quarterly report",
  material: "Material event",
  leadership: "Leadership change",
  deal: "Deal or agreement",
  offering: "Stock or debt offering",
  stake: "Big holder stake",
  proxy: "Shareholder vote",
  insider: "Insider trade",
  congress: "Congress trade",
  contract: "Government contract",
  lobbying: "Lobbying report",
  other: "Other filing",
};

let ready = null;
function ensure() {
  if (!ready) {
    ready = (async () => {
      if (adb.driver === "postgres") return; // migrations own the schema
      await warehouse.attach(); // makes the wh schema available on the connection
      for (const sql of DDL) await adb.exec(sql);
    })().catch((err) => { ready = null; throw err; });
  }
  return ready;
}

const clean = (v, n = 300) => (v == null ? null : String(v).slice(0, n));
const day = (v) => (v && /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null);

// Upserts events. Each: { source, source_id, kind, title, filed_date, ticker?, cik?, event_date?,
// actor?, amount?, direction?, url?, payload?, license? }. Returns how many were written.
async function put(events) {
  await ensure();
  const asOf = new Date().toISOString();
  const rows = [];
  for (const e of events) {
    const filed = day(e.filed_date);
    if (!e.source || !e.source_id || !filed || !KINDS[e.kind]) continue;
    rows.push({
      source: clean(e.source, 40), source_id: clean(e.source_id, 120), cik: clean(e.cik, 10), ticker: e.ticker ? String(e.ticker).toUpperCase().slice(0, 12) : null,
      kind: e.kind, title: clean(e.title || KINDS[e.kind]), event_date: day(e.event_date) || filed, filed_date: filed,
      actor: clean(e.actor, 200), amount: Number.isFinite(e.amount) ? e.amount : null, direction: clean(e.direction, 20),
      url: clean(e.url, 500), payload_json: e.payload ? JSON.stringify(e.payload).slice(0, 4000) : null,
      license: e.license === "internal" ? "internal" : "redistributable", as_of: asOf,
    });
  }
  if (!rows.length) return 0;
  const pg = adb.driver === "postgres";
  await adb.tx(async (t) => {
    for (const r of rows) {
      const table = !pg ? "alt_events" : r.license === "internal" ? "app.events_internal" : "facts.events";
      await t.run(`INSERT INTO ${table} (source, source_id, cik, ticker, kind, title, event_date, filed_date, actor, amount, direction, url, payload_json, license, as_of)
        VALUES (@source, @source_id, @cik, @ticker, @kind, @title, @event_date, @filed_date, @actor, @amount, @direction, @url, @payload_json, @license, @as_of)
        ON CONFLICT (source, source_id) DO UPDATE SET cik = excluded.cik, ticker = excluded.ticker, kind = excluded.kind, title = excluded.title,
          event_date = excluded.event_date, filed_date = excluded.filed_date, actor = excluded.actor, amount = excluded.amount,
          direction = excluded.direction, url = excluded.url, payload_json = excluded.payload_json, license = excluded.license, as_of = excluded.as_of`, r);
    }
  });
  return rows.length;
}

// A company's events, newest filed first. kinds: array of KINDS keys (all when empty).
// before / beforeId: the last row of the previous page (paging backwards). since: earliest filed_date.
async function list({ ticker, kinds = [], since = null, before = null, beforeId = null, limit = 50, redistributableOnly = false } = {}) {
  await ensure();
  const args = { ticker: String(ticker || "").toUpperCase(), since: since || "0000-00-00", before: before || "9999-99-99", beforeId: Number(beforeId) || 2147483647, limit: Math.max(1, Math.min(200, Number(limit) || 50)) };
  const ks = (Array.isArray(kinds) ? kinds : String(kinds || "").split(",")).filter((k) => KINDS[k]);
  const kindSql = ks.length ? `AND kind IN (${ks.map((_, i) => `@k${i}`).join(", ")})` : "";
  ks.forEach((k, i) => { args[`k${i}`] = k; });
  const rows = await adb.many(`SELECT id, source, source_id, ticker, kind, title, event_date, filed_date, actor, amount, direction, url, payload_json, license, as_of
    FROM alt_events WHERE ticker = @ticker AND filed_date >= @since AND (filed_date < @before OR (filed_date = @before AND id < @beforeId)) ${kindSql} ${redistributableOnly ? "AND license = 'redistributable'" : ""}
    ORDER BY filed_date DESC, id DESC LIMIT @limit`, args);
  return rows.map(({ payload_json, ...r }) => ({ ...r, payload: payload_json ? JSON.parse(payload_json) : null }));
}

// How many events of each kind a company has (for the filter chips).
async function counts(ticker) {
  await ensure();
  const rows = await adb.many("SELECT kind, COUNT(*) AS n, MAX(filed_date) AS latest FROM alt_events WHERE ticker = @ticker GROUP BY kind", { ticker: String(ticker || "").toUpperCase() });
  return Object.fromEntries(rows.map((r) => [r.kind, { n: r.n, latest: r.latest }]));
}

module.exports = { put, list, counts, ensure, KINDS, DDL };
