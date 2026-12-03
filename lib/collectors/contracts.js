// Federal contract awards (USAspending.gov transactions) into the events timeline (public-data
// rebuild plan step 2.5). USAspending is searched by recipient name text, which also finds
// look-alikes ("Apple" finds "Apple Hospitality REIT"), so a transaction is dropped when its
// recipient resolves through securityMaster.match() to a different ticker. Recipients that
// don't resolve (often subsidiaries, e.g. "Raytheon Company" under RTX) are kept.
//
// Only obligations of $1M or more are kept; smaller orders and de-obligations are noise on a
// timeline. USAspending posts Defense Department awards up to 90 days late, so event_date and
// filed_date are the action date and recent DoD awards arrive late.
const adb = require("../db");
const usaspending = require("../sources/usaspending");
const govData = require("../sources/govData");
const { recipientSearchText } = require("../govContracts");
const securityMaster = require("../securityMaster");
const altEvents = require("../altEvents");
const { define, HOUR, DAY } = require("./index");
const { trackedSymbols } = require("./universe");

const SOURCE = "usaspending";
const MIN_AMOUNT = 1e6;
const DAYS = 90;
const PER_RUN = 60;

const DDL = [
  `CREATE TABLE IF NOT EXISTS wh.contracts_checked (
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

function money(n) {
  const a = Math.abs(n);
  if (a >= 1e9) return `$${(n / 1e9).toFixed(a >= 1e10 ? 0 : 1)}B`;
  if (a >= 1e6) return `$${(n / 1e6).toFixed(a >= 1e8 ? 0 : 1)}M`;
  return `$${Math.round(n).toLocaleString("en-US")}`;
}

// Short, readable award description: USAspending text is often upper case and very long.
function shortDesc(s) {
  let d = String(s || "").replace(/\s+/g, " ").trim();
  if (d && d === d.toUpperCase()) d = d.toLowerCase().replace(/^./, (c) => c.toUpperCase());
  return d.length > 120 ? `${d.slice(0, 117).replace(/\s+\S*$/, "")}...` : d;
}

// One USAspending transaction -> an event, or null when it's under the floor. Pure.
function toEvent(ticker, r) {
  if (!Number.isFinite(r.amount) || r.amount < MIN_AMOUNT || !r.date || !r.awardId) return null;
  const desc = shortDesc(r.description);
  return {
    source: SOURCE, source_id: `${r.awardId}:${r.date}:${Math.round(r.amount)}`, ticker, kind: "contract",
    title: `${money(r.amount)} ${r.agency || "federal"} contract${desc ? `: ${desc}` : ""}`,
    event_date: r.date, filed_date: r.date, actor: r.agency || null, amount: Math.round(r.amount), direction: null, url: r.url,
    payload: { awardId: r.awardId, recipient: r.recipient || null, agency: r.agency || null, description: r.description || null },
  };
}

// False only when the recipient clearly belongs to another listed company.
async function recipientFits(recipient, ticker, match = securityMaster.match) {
  if (!recipient) return true;
  const m = await match(recipient, { source: SOURCE, ticker, queue: false });
  return !m.ticker || m.ticker.toUpperCase() === ticker.toUpperCase();
}

async function defaultLookup(ticker) {
  const name = await govData.companyName(ticker);
  const searchText = name ? recipientSearchText(name) : null;
  return searchText ? usaspending.getRecentContracts(searchText, DAYS) : [];
}

async function collect({ symbols = null, now = new Date(), lookup = defaultLookup, match = securityMaster.match, perRun = PER_RUN } = {}) {
  await ensure();
  const list = [...(symbols || await trackedSymbols())].map((s) => String(s).toUpperCase());
  const checked = new Map((await adb.many("SELECT ticker, checked_at FROM contracts_checked")).map((r) => [r.ticker, r.checked_at]));
  const order = list.sort((a, b) => (checked.get(a) || "").localeCompare(checked.get(b) || "") || a.localeCompare(b)).slice(0, perRun);
  let rows = 0, failed = 0;
  for (const ticker of order) {
    let txns;
    try { txns = await lookup(ticker); } catch { failed++; continue; }
    const fits = [];
    for (const r of txns || []) if (await recipientFits(r.recipient, ticker, match)) fits.push(r);
    const events = fits.map((r) => toEvent(ticker, r)).filter(Boolean);
    if (events.length) rows += await altEvents.put(events);
    await adb.run(`INSERT INTO contracts_checked (ticker, checked_at, kept) VALUES (@ticker, @at, @kept)
      ON CONFLICT (ticker) DO UPDATE SET checked_at = excluded.checked_at, kept = excluded.kept`, { ticker, at: new Date().toISOString(), kept: events.length });
  }
  if (order.length && failed === order.length) throw new Error(`USAspending failed for all ${failed} symbols checked`);
  const notes = [`${order.length - failed} of ${list.length} names checked`];
  if (failed) notes.push(`${failed} failed`);
  return { rows, asOf: now.toISOString().slice(0, 10), message: notes.join(", ") };
}

define({
  name: "usaspending-contracts",
  label: "Federal contracts",
  source: "USAspending.gov contract transactions",
  sourceUrl: "https://www.usaspending.gov/search",
  everyMs: 4 * HOUR,
  delayMs: 12 * 60 * 1000,
  staleAfterMs: 2 * DAY,
  collect: () => collect(),
});

module.exports = { collect, toEvent, recipientFits, money, shortDesc, SOURCE };
