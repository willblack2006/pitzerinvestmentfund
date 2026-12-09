// FD-23 data trust badges: for each key number the app shows, where it comes from, when the source says it
// is from, and whether that is fresh, stale or missing. Built from metadata the app already keeps: the
// valuation's priceSource/asOf/stale (lib/metrics), the screener snapshot's as_of, the NAV ledger, and each
// collector's last good run and health (lib/collectors). Nothing is guessed: no date means "missing" or
// "stale" with the reason, never "fresh".
const adb = require("./db");
const HOUR = 36e5, DAY = 24 * HOUR;

// state of one source. maxAgeMs: older than this is stale. A missing date is "missing".
function classify(asOf, maxAgeMs, now = Date.now()) {
  if (!asOf) return "missing";
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(String(asOf)) ? `${asOf}T23:59:59Z` : /Z|[+-]\d\d:?\d\d$/.test(String(asOf)) ? asOf : `${String(asOf).replace(" ", "T")}Z`);
  if (!Number.isFinite(t)) return "missing";
  return now - t > maxAgeMs ? "stale" : "fresh";
}

const item = (key, label, source, asOf, maxAgeMs, extra = {}) => {
  const state = extra.forceState || classify(asOf, maxAgeMs, extra.now);
  const { forceState, now, ...rest } = extra;
  return { key, label, source, asOf: asOf || null, state, ...rest };
};

// Collector-backed numbers: a failing or never-run collector is not "fresh" however recent an old row is.
const COLLECTORS = [
  ["insiders", "Insider trades", "sec-form4", "SEC Form 4 filings", "#/insiders"],
  ["congress", "Congress trades", "congress-trades", "House Clerk and Senate eFD disclosures (members only)", "#/market/congress"],
  ["contracts", "Government contracts", "usaspending-contracts", "USAspending.gov", "#/data-health"],
  ["shortVolume", "Short volume", "finra-short-volume", "FINRA Reg SHO", "#/data-health"],
  ["estimates", "Analyst estimates", "yahoo-estimates", "Yahoo Finance", "#/data-health"],
  ["factors", "Fama-French factors", "french-factors", "Kenneth R. French Data Library", "#/factors"],
];

async function gather({ now = Date.now() } = {}) {
  const out = [];
  const safe = async (fn, fallback = null) => { try { return await fn(); } catch { return fallback; } };

  const val = await safe(() => require("./portfolio").currentValuation());
  if (val?.v) {
    const stale = val.v.rows.filter((r) => r.stale).length;
    out.push(item("prices", "Holding prices and NAV", val.v.rows.some((r) => r.priceSource === "live") ? "Yahoo Finance quotes" : "Stored prices", val.v.asOf, 4 * DAY,
      { now, detail: val.v.rows.length ? `${stale} of ${val.v.rows.length} holdings priced from a stored value, not a live quote.` : "No holdings.", link: "#/holdings", forceState: val.v.rows.length && stale === val.v.rows.length && classify(val.v.asOf, 4 * DAY, now) === "fresh" ? "stale" : undefined }));
  } else out.push(item("prices", "Holding prices and NAV", "Yahoo Finance quotes", null, DAY, { now, detail: "Valuation could not be computed.", link: "#/holdings" }));

  const nav = await safe(() => adb.one("SELECT MAX(date) AS d FROM nav_history WHERE totalValue > 0"));
  out.push(item("nav", "Fund return (NAV history)", "PIF valuation snapshots", nav?.d || null, 5 * DAY, { now, link: "#/performance" }));

  const snap = await safe(() => adb.one("SELECT MAX(as_of) AS d, COUNT(*) AS n, MAX(source) AS s FROM screen_snapshot"));
  out.push(item("screener", "Valuation multiples and screener fields", snap?.s || "Finviz", snap?.n ? snap.d : null, 4 * DAY, { now, detail: snap?.n ? `${snap.n} stocks stored.` : "No universe pull stored yet.", link: "#/screen" }));

  const f13 = await safe(() => adb.one("SELECT MAX(filedAt) AS d FROM thirteenf_filers WHERE accession != 'seed'"));
  out.push(item("thirteenf", "13F institutional holdings", "SEC EDGAR 13F-HR", f13?.d || null, 120 * DAY, { now, detail: "Quarterly, filed up to 45 days after quarter end.", link: "#/13f" }));

  let collectors = [];
  try { const c = require("./collectors"); c.loadAll(); collectors = (await c.status({ now })).collectors; } catch { /* leave empty */ }
  for (const [key, label, name, source, link] of COLLECTORS) {
    const c = collectors.find((x) => x.name === name);
    const asOf = c?.lastGood?.as_of || c?.lastGood?.finished_at || null;
    let state = !c || c.health === "never" ? "missing" : c.health === "failing" || c.health === "stale" ? "stale" : classify(asOf, c.staleAfterMs, now) === "missing" ? "stale" : classify(asOf, c.staleAfterMs, now);
    if (c && c.health === "ok" && !asOf) state = "stale";
    out.push({ key, label, source, asOf, state, detail: !c ? "Collector not registered." : c.health === "never" ? "This collector has not run yet." : `Collector health: ${c.health}.`, link,
      ...(key === "congress" ? { license: "internal" } : {}) });
  }
  return out;
}

function summarize(items) {
  const n = (s) => items.filter((i) => i.state === s).length;
  return { fresh: n("fresh"), stale: n("stale"), missing: n("missing"), total: items.length };
}

module.exports = { classify, gather, summarize, item };
