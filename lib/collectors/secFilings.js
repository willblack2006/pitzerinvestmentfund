// SEC filings on holdings and watchlist names, as timeline events (rebuild plan step 2.1, first
// source for the events timeline). Reads each company's EDGAR submissions list (already cached
// for 6 hours by lib/sources/sec.js, through the shared SEC limit) and keeps the forms that matter
// to an investor. Form 4 insider trades come in step 2.3 from their own feed.
const sec = require("../sources/sec");
const altEvents = require("../altEvents");
const { define, HOUR, DAY } = require("./index");
const { trackedSymbols } = require("./universe");

const SOURCE = "sec_edgar";
const SINCE_DAYS = 730;

// 8-K item numbers -> what members care about. The first matching item decides the kind.
const ITEMS = [
  ["2.02", "earnings", "Results of operations"],
  ["5.02", "leadership", "Director or officer change"],
  ["1.01", "deal", "Material agreement"],
  ["2.01", "deal", "Acquisition or sale of assets"],
  ["1.02", "deal", "Ended a material agreement"],
  ["5.07", "proxy", "Shareholder vote results"],
  ["2.03", "offering", "New debt or obligation"],
  ["3.02", "offering", "Unregistered share sale"],
  ["2.05", "material", "Restructuring or layoffs"],
  ["2.06", "material", "Impairment"],
  ["4.02", "material", "Earlier financials can't be relied on"],
  ["4.01", "material", "Auditor change"],
  ["1.03", "material", "Bankruptcy"],
  ["3.01", "material", "Listing notice"],
  ["7.01", "material", "Regulation FD disclosure"],
  ["8.01", "material", "Other events"],
];

// One EDGAR filing -> an event, or null when the form isn't kept. Pure.
function toEvent(symbol, f) {
  const form = String(f.form || "");
  const base = { source: SOURCE, source_id: f.accession, ticker: symbol, filed_date: f.filingDate, event_date: f.reportDate || f.filingDate, url: f.url, payload: { form } };
  if (form === "8-K" || form === "8-K/A") {
    const items = String(f.items || "").split(",").map((s) => s.trim()).filter(Boolean);
    const hit = ITEMS.find(([n]) => items.includes(n));
    const named = items.map((n) => ITEMS.find(([x]) => x === n)?.[2]).filter(Boolean);
    return { ...base, kind: hit ? hit[1] : "material", title: `${form}: ${named.length ? named.join("; ") : "Current report"}`, event_date: f.filingDate, payload: { form, items } };
  }
  if (/^10-K/.test(form) || /^20-F/.test(form)) return { ...base, kind: "report", title: `${form}: annual report` };
  if (/^10-Q/.test(form)) return { ...base, kind: "report", title: `${form}: quarterly report` };
  if (/^(S-1|S-3|F-1|F-3|424B)/.test(form)) return { ...base, kind: "offering", title: `${form}: securities offering` };
  if (/^(SC 13D|SC 13G|SCHEDULE 13D|SCHEDULE 13G)/i.test(form)) return { ...base, kind: "stake", title: `${form}: 5%+ holder filing` };
  if (/^(DEF 14A|DEFA14A|PRE 14A)$/.test(form)) return { ...base, kind: "proxy", title: `${form}: proxy statement` };
  if (/^(SC TO|SC 14D9)/.test(form)) return { ...base, kind: "deal", title: `${form}: tender offer` };
  return null;
}

async function collect({ symbols = null, getFilings = sec.getAllRecentFilings, now = new Date() } = {}) {
  const since = new Date(now.getTime() - SINCE_DAYS * DAY).toISOString().slice(0, 10);
  const list = [...(symbols || await trackedSymbols())];
  const events = [];
  let failed = 0, covered = 0;
  for (const symbol of list) {
    let filings;
    try { filings = await getFilings(symbol); } catch { failed++; continue; }
    if (!filings?.length) continue; // ETFs and foreign names without EDGAR filings
    covered++;
    for (const f of filings) {
      if (!f.filingDate || f.filingDate < since) continue;
      const e = toEvent(symbol, f);
      if (e) events.push(e);
    }
  }
  if (failed && failed === list.length) throw new Error(`EDGAR returned nothing for all ${failed} symbols`);
  const rows = await altEvents.put(events);
  return { rows, asOf: now.toISOString().slice(0, 10), message: `${covered} of ${list.length} symbols have SEC filings${failed ? `, ${failed} failed` : ""}` };
}

define({
  name: "sec-filings",
  label: "SEC filings timeline",
  source: "SEC EDGAR submissions",
  sourceUrl: "https://www.sec.gov/edgar/sec-api-documentation",
  everyMs: 6 * HOUR,
  delayMs: 4 * 60 * 1000,
  staleAfterMs: 2 * DAY,
  collect: () => collect(),
});

module.exports = { collect, toEvent, ITEMS, SOURCE };
