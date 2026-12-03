// Federal lobbying disclosures (Senate LDA filings at lda.gov) into the events timeline
// (public-data rebuild plan step 2.4). lda.gov is searched by client name, which also returns
// look-alike clients ("Apple" finds "Applebee's"), so each filing's client goes through
// securityMaster.match() with the ticker as a hint and only filings that resolve to that ticker
// are kept. A reviewed alias on #/name-matches overrides the automatic match either way.
//
// lda.gov throttles anonymous callers, so each run checks a slice of the tracked names, oldest
// checked first (wh.lda_checked), with a pause between symbols. LDA_API_KEY raises the limit.
const adb = require("../db");
const govData = require("../sources/govData");
const securityMaster = require("../securityMaster");
const altEvents = require("../altEvents");
const { define, HOUR, DAY } = require("./index");
const { trackedSymbols } = require("./universe");

const SOURCE = "lda";
const PER_RUN = 40;

const DDL = [
  `CREATE TABLE IF NOT EXISTS wh.lda_checked (
    ticker TEXT PRIMARY KEY,
    checked_at TEXT NOT NULL,
    kept INTEGER NOT NULL DEFAULT 0
  )`,
];
let ready = null;
function ensure() {
  if (!ready) {
    ready = (async () => {
      await altEvents.ensure();
      if (adb.driver !== "postgres") for (const s of DDL) await adb.exec(s); // migrations own the Postgres schema
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

const PERIOD_END = { first_quarter: "03-31", second_quarter: "06-30", third_quarter: "09-30", fourth_quarter: "12-31", mid_year: "06-30", year_end: "12-31" };
const PERIOD_LABEL = { first_quarter: "Q1", second_quarter: "Q2", third_quarter: "Q3", fourth_quarter: "Q4", mid_year: "first half", year_end: "second half" };
const usd = (n) => `$${Math.round(n).toLocaleString("en-US")}`;

// Amendments restate a report already stored (keeping them would double-count spending).
const isAmendment = (code) => /^(RA|[1-4]A|MA|YA)$/i.test(String(code || "")) || /amendment/i.test(String(code || ""));

// One parsed LDA filing (govData.parseLda) -> a timeline event, or null. Pure.
function toEvent(ticker, f) {
  if (!f.id || !f.posted || isAmendment(f.typeCode)) return null;
  const code = String(f.typeCode || "").toUpperCase();
  const when = f.periodCode && PERIOD_LABEL[f.periodCode] ? ` (${PERIOD_LABEL[f.periodCode]} ${f.year})` : f.year ? ` (${f.year})` : "";
  const issues = (f.issues || []).slice(0, 3).join(", ");
  const inHouse = f.amountKind === "in-house spend" || (f.registrant && f.client && securityMaster.normalize(f.registrant) === securityMaster.normalize(f.client));
  let title;
  if (code === "RR") title = `Hired ${f.registrant || "a lobbying firm"}${issues ? ` to lobby on ${issues}` : ""}`;
  else if (/T$/.test(code)) title = `Ended lobbying engagement with ${f.registrant || "a firm"}${when}`;
  else if (f.amountUsd && inHouse) title = `Spent ${usd(f.amountUsd)} on in-house lobbying${when}${issues ? `: ${issues}` : ""}`;
  else if (f.amountUsd) title = `Paid ${f.registrant || "a lobbying firm"} ${usd(f.amountUsd)} to lobby${issues ? ` on ${issues}` : ""}${when}`;
  else title = `Lobbying report${f.registrant && !inHouse ? ` by ${f.registrant}` : ""}${when}, under $5,000 or none`;
  const end = PERIOD_END[f.periodCode];
  return {
    source: SOURCE, source_id: f.id, ticker, kind: "lobbying", title,
    event_date: end && f.year ? `${f.year}-${end}` : f.posted, filed_date: f.posted,
    actor: f.registrant || null, amount: f.amountUsd || null, direction: null, url: f.url,
    payload: { client: f.client, registrant: f.registrant, type: f.type, period: f.period, amountKind: f.amountKind, issues: f.issues || [], agencies: f.agencies || [], detail: f.detail || null },
  };
}

// Keeps a filing only when its client resolves to this ticker.
async function clientIsTicker(client, ticker, match = securityMaster.match) {
  if (!client) return false;
  const m = await match(client, { source: SOURCE, ticker, queue: false });
  return !!m.ticker && m.ticker.toUpperCase() === ticker.toUpperCase();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function collect({ symbols = null, now = new Date(), fetchFilings = govData.lobbying, match = securityMaster.match, perRun = PER_RUN, pauseMs = process.env.LDA_API_KEY ? 1000 : 8000 } = {}) {
  await ensure();
  const list = [...(symbols || await trackedSymbols())].map((s) => String(s).toUpperCase());
  const checked = new Map((await adb.many("SELECT ticker, checked_at FROM lda_checked")).map((r) => [r.ticker, r.checked_at]));
  const order = list.sort((a, b) => (checked.get(a) || "").localeCompare(checked.get(b) || "") || a.localeCompare(b)).slice(0, perRun);
  let rows = 0, failed = 0, i = 0;
  for (const ticker of order) {
    if (i++ && pauseMs) await sleep(pauseMs);
    let data;
    try { data = await fetchFilings(ticker); } catch { failed++; continue; }
    const fits = [];
    for (const f of data?.filings || []) if (await clientIsTicker(f.client, ticker, match)) fits.push(f);
    const events = fits.map((f) => toEvent(ticker, f)).filter(Boolean);
    if (events.length) rows += await altEvents.put(events);
    await adb.run(`INSERT INTO lda_checked (ticker, checked_at, kept) VALUES (@ticker, @at, @kept)
      ON CONFLICT (ticker) DO UPDATE SET checked_at = excluded.checked_at, kept = excluded.kept`, { ticker, at: new Date().toISOString(), kept: events.length });
  }
  if (order.length && failed === order.length) throw new Error(`lda.gov failed for all ${failed} symbols checked`);
  const notes = [`${order.length - failed} of ${list.length} names checked`];
  if (failed) notes.push(`${failed} failed`);
  return { rows, asOf: now.toISOString().slice(0, 10), message: notes.join(", ") };
}

define({
  name: "lda-lobbying",
  label: "Lobbying (LDA)",
  source: "Senate Lobbying Disclosure Act filings (lda.gov)",
  sourceUrl: "https://lda.gov/filings/public/filing/search/",
  everyMs: 3 * HOUR,
  delayMs: 10 * 60 * 1000,
  staleAfterMs: 2 * DAY,
  collect: () => collect(),
});

module.exports = { collect, toEvent, clientIsTicker, isAmendment, SOURCE };
