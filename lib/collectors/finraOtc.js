// FINRA OTC transparency data into wh.alt_series (public-data rebuild plan step 2.6):
//   - weekly ATS ("dark pool") and non-ATS off-exchange volume per symbol (otcMarket/weeklySummary,
//     summary types ATS_W_SMBL and OTC_W_SMBL). FINRA publishes Tier 1 names two weeks after the
//     week and everything else four weeks after.
//   - twice-monthly short interest per symbol (otcMarket/consolidatedShortInterest).
// Both come from FINRA's Query API, whose public datasets need no key. Field names follow FINRA's
// dataset dictionaries; the build sandbox has no network, so parsing is defensive and a run that
// gets rows without the expected fields fails loudly instead of storing zeros.
//
// Series (source "finra_otc"): ats_shares, ats_trades, otc_shares, otc_trades dated by week start;
// (source "finra_si"): short_interest, si_avg_volume, days_to_cover dated by settlement date.
const adb = require("../db");
const warehouse = require("../warehouse");
const { define, HOUR, DAY } = require("./index");
const { trackedSymbols, wholeMarket } = require("./universe");

const API = "https://api.finra.org/data/group/otcMarket/name";
const OTC = "finra_otc";
const SI = "finra_si";
const PAGE = 5000;
const SYMBOL_CHUNK = 200;

const day = (s) => (typeof s === "string" && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);
const num = (v) => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const iso = (d) => d.toISOString().slice(0, 10);

// FINRA Query API POST. Returns an array of records.
async function finraQuery(dataset, body, fetchImpl = fetch) {
  const res = await fetchImpl(`${API}/${dataset}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status === 204) return [];
  if (!res.ok) throw new Error(`FINRA ${dataset} returned ${res.status}`);
  const json = await res.json();
  return Array.isArray(json) ? json : [];
}

// Every record for a date range, for the given symbols (or all when symbols is null), paging.
async function queryAll(dataset, { dateField, from, to, symbolField, symbols, extra = [] }, query = finraQuery) {
  const chunks = symbols ? Array.from({ length: Math.ceil(symbols.length / SYMBOL_CHUNK) }, (_, i) => symbols.slice(i * SYMBOL_CHUNK, (i + 1) * SYMBOL_CHUNK)) : [null];
  const out = [];
  for (const chunk of chunks) {
    for (let offset = 0; ; offset += PAGE) {
      const body = {
        limit: PAGE, offset,
        dateRangeFilters: [{ fieldName: dateField, startDate: from, endDate: to }],
        ...(extra.length ? { compareFilters: extra } : {}),
        ...(chunk ? { domainFilters: [{ fieldName: symbolField, values: chunk }] } : {}),
      };
      const page = await query(dataset, body);
      out.push(...page);
      if (page.length < PAGE) break;
    }
  }
  return out;
}

// weeklySummary records -> alt_series rows. Pure.
function atsRows(records) {
  const rows = [];
  for (const r of records) {
    const sym = String(r.issueSymbolIdentifier || "").toUpperCase().trim();
    const date = day(r.weekStartDate);
    const kind = r.summaryTypeCode === "ATS_W_SMBL" ? "ats" : r.summaryTypeCode === "OTC_W_SMBL" ? "otc" : null;
    if (!sym || !date || !kind) continue;
    const shares = num(r.totalWeeklyShareQuantity), trades = num(r.totalWeeklyTradeCount);
    if (shares != null) rows.push({ source: OTC, entity: sym, metric: `${kind}_shares`, date, value: shares });
    if (trades != null) rows.push({ source: OTC, entity: sym, metric: `${kind}_trades`, date, value: trades });
  }
  return rows;
}

// consolidatedShortInterest records -> alt_series rows. Pure.
function shortInterestRows(records) {
  const rows = [];
  for (const r of records) {
    const sym = String(r.symbolCode || "").toUpperCase().trim();
    const date = day(r.settlementDate);
    if (!sym || !date) continue;
    const put = (metric, v) => { if (v != null) rows.push({ source: SI, entity: sym, metric, date, value: v }); };
    put("short_interest", num(r.currentShortPositionQuantity));
    put("si_avg_volume", num(r.averageDailyVolumeQuantity));
    put("days_to_cover", num(r.daysToCoverQuantity));
  }
  return rows;
}

async function putRows(rows) {
  if (!rows.length) return 0;
  await warehouse.attach();
  await adb.tx(async (t) => {
    for (const r of rows) {
      await t.run(`INSERT INTO alt_series (source, entity, metric, date, value) VALUES (@source, @entity, @metric, @date, @value)
        ON CONFLICT (source, entity, metric, date) DO UPDATE SET value = excluded.value`, r);
    }
  });
  return rows.length;
}

const latest = (rows) => rows.reduce((m, r) => (r.date > m ? r.date : m), "") || null;
const symbolsFor = async (symbols, all) => (all ? null : [...(symbols || await trackedSymbols())].map((s) => String(s).toUpperCase()).sort());

// Re-reads the last 8 weeks each run: FINRA posts late tiers and revisions inside that window.
async function collectAts({ symbols = null, all = wholeMarket(), now = new Date(), query = finraQuery } = {}) {
  const syms = await symbolsFor(symbols, all);
  if (syms && !syms.length) return { rows: 0, asOf: null, message: "no tracked symbols" };
  const from = iso(new Date(now.getTime() - 56 * DAY));
  const recs = await queryAll("weeklySummary", { dateField: "weekStartDate", from, to: iso(now), symbolField: "issueSymbolIdentifier", symbols: syms }, query);
  const rows = atsRows(recs);
  if (recs.length && !rows.length) throw new Error(`FINRA weeklySummary returned ${recs.length} records in an unexpected shape`);
  return { rows: await putRows(rows), asOf: latest(rows), message: `${recs.length} weekly records since ${from}` };
}

async function collectShortInterest({ symbols = null, all = wholeMarket(), now = new Date(), query = finraQuery } = {}) {
  const syms = await symbolsFor(symbols, all);
  if (syms && !syms.length) return { rows: 0, asOf: null, message: "no tracked symbols" };
  const from = iso(new Date(now.getTime() - 75 * DAY));
  const recs = await queryAll("consolidatedShortInterest", { dateField: "settlementDate", from, to: iso(now), symbolField: "symbolCode", symbols: syms }, query);
  const rows = shortInterestRows(recs);
  if (recs.length && !rows.length) throw new Error(`FINRA consolidatedShortInterest returned ${recs.length} records in an unexpected shape`);
  return { rows: await putRows(rows), asOf: latest(rows), message: `${recs.length} records since ${from}` };
}

define({
  name: "finra-ats-weekly",
  label: "Off-exchange (ATS) volume",
  source: "FINRA OTC Transparency weekly summary",
  sourceUrl: "https://otctransparency.finra.org/otctransparency/AtsIssueData",
  everyMs: 12 * HOUR,
  delayMs: 14 * 60 * 1000,
  staleAfterMs: 10 * DAY,
  collect: () => collectAts(),
});

define({
  name: "finra-short-interest",
  label: "Short interest",
  source: "FINRA consolidated short interest",
  sourceUrl: "https://www.finra.org/finra-data/browse-catalog/equity-short-interest/data",
  everyMs: 12 * HOUR,
  delayMs: 16 * 60 * 1000,
  staleAfterMs: 20 * DAY,
  collect: () => collectShortInterest(),
});

module.exports = { collectAts, collectShortInterest, atsRows, shortInterestRows, queryAll, putRows, OTC, SI };
