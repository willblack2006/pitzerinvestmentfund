// Congress members' reported trades (House Clerk + Senate eFD Periodic Transaction Reports) into
// the events timeline (public-data rebuild plan step 2.2). The chamber modules already fetch,
// parse and cache each report; this collector turns their trades into "congress" events so they
// sit next to filings and insider trades, with history kept past the 60-day fetch window.
//
// Tickers come straight from the filing (the House text names it in parentheses, the Senate
// table has a Ticker column), so no name matching is needed. Both disclosure sites restrict
// commercial use (5 U.S.C. 13107), so rows are licensed "internal".
const house = require("../sources/houseDisclosures");
const senate = require("../sources/senateDisclosures");
const altEvents = require("../altEvents");
const { define, HOUR, DAY } = require("./index");
const { trackedSymbols, wholeMarket } = require("./universe");

const SOURCE = "congress_ptr";
const DAYS = 60; // same window as the scheduler's cache warm-up, so these reads hit the cache

const DIRECTION = { Purchase: "buy", Sale: "sell", "Partial sale": "sell" };
const VERB = { Purchase: "bought", Sale: "sold", "Partial sale": "sold part of", Exchange: "exchanged" };

// "$1,001 - $15,000" -> 1001, "Over $50,000,000" -> 50000000
function amountLow(s) {
  const m = /\$([\d,]+)/.exec(String(s || ""));
  return m ? Number(m[1].replace(/,/g, "")) : null;
}

// A stable id for a report: the House DocID, else the Senate report path.
const filingKey = (f) => f.docId || String(f.url || "").replace(/^https?:\/\/[^/]+/, "").replace(/\/+$/, "");

// One chamber filing -> events, one per reported trade. Pure.
function toEvents(filing) {
  const chamber = filing.chamber || "";
  const key = `${chamber}:${filingKey(filing)}`;
  return (filing.trades || []).map((t, i) => {
    const ticker = String(t.ticker || "").toUpperCase().trim();
    if (!ticker) return null;
    const who = filing.name ? `${filing.name}${chamber ? ` (${chamber}${filing.district ? `, ${filing.district}` : ""})` : ""}` : "A member of Congress";
    const holder = t.owner && !/^self$/i.test(t.owner) ? ` (${t.owner.toLowerCase()})` : "";
    const what = t.assetType === "option" ? `${ticker} options` : ticker;
    return {
      source: SOURCE, source_id: `${key}:${i}`, ticker, kind: "congress",
      title: `${who} ${VERB[t.type] || "traded"} ${what}${t.amount ? `, ${t.amount}` : ""}${holder}`,
      event_date: t.tradeDate || filing.filingDate, filed_date: filing.filingDate, actor: filing.name || null,
      amount: amountLow(t.amount), direction: DIRECTION[t.type] || null, url: filing.url, license: "internal",
      payload: { chamber, district: filing.district || null, owner: t.owner || null, type: t.type, assetType: t.assetType, assetName: t.assetName || null, amountRange: t.amount || null, notifiedDate: t.notifiedDate || null },
    };
  }).filter(Boolean);
}

async function defaultGetChambers(days) {
  const [h, s] = await Promise.all([
    house.getRecentPtrs(days).catch((e) => ({ filings: [], error: e.message })),
    senate.getRecentPtrs(days).catch((e) => ({ filings: [], error: e.message })),
  ]);
  return {
    filings: [...h.filings.map((f) => ({ ...f, chamber: "House" })), ...s.filings.map((f) => ({ ...f, chamber: "Senate" }))],
    errors: [h.error && `House: ${h.error}`, s.error && `Senate: ${s.error}`].filter(Boolean),
  };
}

async function collect({ symbols = null, all = wholeMarket(), now = new Date(), getChambers = defaultGetChambers } = {}) {
  const { filings, errors = [] } = await getChambers(DAYS);
  if (errors.length === 2) throw new Error(errors.join("; "));
  const keep = all ? null : new Set([...(symbols || await trackedSymbols())].map((s) => String(s).toUpperCase()));
  const events = filings.flatMap(toEvents).filter((e) => !keep || keep.has(e.ticker));
  const rows = events.length ? await altEvents.put(events) : 0;
  const notes = [`${filings.length} reports, ${rows} trades in ${all ? "any" : "tracked"} names`];
  const unreadable = filings.filter((f) => f.error).length;
  if (unreadable) notes.push(`${unreadable} unreadable`);
  notes.push(...errors);
  return { rows, asOf: now.toISOString().slice(0, 10), message: notes.join(", ") };
}

define({
  name: "congress-trades",
  label: "Congress trades",
  source: "House Clerk and Senate eFD periodic transaction reports",
  sourceUrl: "https://disclosures-clerk.house.gov/FinancialDisclosure",
  everyMs: 6 * HOUR,
  delayMs: 8 * 60 * 1000,
  staleAfterMs: 3 * DAY,
  collect: () => collect(),
});

module.exports = { collect, toEvents, amountLow, SOURCE };
