// Insider trades straight from SEC Form 4 filings (public-data rebuild plan step 2.3), into the
// events timeline (lib/altEvents). Open-market buys (code P) and sales (code S) become "insider"
// events; awards, option exercises and tax withholding are parsed but not shown, because they
// aren't decisions to buy or sell. Every Form 4 we've read is remembered in wh.form4_seen so it's
// fetched once. Requests go through the shared SEC limit.
//
// Not yet: the insider score (lib/insiderSignals.js) still reads Finnhub; switching it to these
// rows is the follow-up once a few weeks of history are stored.
const adb = require("../db");
const sec = require("../sources/sec");
const { secFetch } = require("../secFetch");
const altEvents = require("../altEvents");
const { define, HOUR, DAY } = require("./index");
const { trackedSymbols } = require("./universe");

const SOURCE = "sec_form4";
const BACKFILL_DAYS = 180;
const MAX_FETCH_PER_RUN = 400; // about a minute at the SEC limit; the rest waits for the next run

const DDL = [
  `CREATE TABLE IF NOT EXISTS wh.form4_seen (
    accession TEXT PRIMARY KEY,
    ticker TEXT,
    filed_date TEXT,
    trades INTEGER NOT NULL DEFAULT 0,
    seen_at TEXT NOT NULL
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

// ---- XML parsing (Form 4 is small, flat and machine-generated, so tag matching is enough) ----
const unxml = (s) => String(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&").trim();
const blocks = (xml, tag) => [...String(xml).matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => m[1]);
const first = (xml, tag) => blocks(xml, tag)[0] ?? null;
// <transactionShares><value>100</value></transactionShares> or a bare tag
function val(xml, tag) {
  const b = first(xml, tag);
  if (b == null) return null;
  const v = first(b, "value");
  return unxml(v ?? b.replace(/<[^>]+>/g, ""));
}
function num(s) {
  if (s == null || s === "") return null;
  const n = Number(String(s).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}
const flag = (s) => s === "1" || /^true$/i.test(String(s || ""));

// One Form 4 XML -> { issuerTicker, owners: [{ name, role }], trades: [...], plan10b51 }
function parseForm4(xml) {
  const issuer = first(xml, "issuer") || "";
  const owners = blocks(xml, "reportingOwner").map((o) => {
    const rel = first(o, "reportingOwnerRelationship") || "";
    const roles = [];
    if (flag(val(rel, "isDirector"))) roles.push("Director");
    if (flag(val(rel, "isOfficer"))) roles.push(val(rel, "officerTitle") || "Officer");
    if (flag(val(rel, "isTenPercentOwner"))) roles.push("10% owner");
    if (flag(val(rel, "isOther"))) roles.push(val(rel, "otherText") || "Other");
    return { name: val(o, "rptOwnerName") || "", role: roles.join(", ") };
  });
  const trades = blocks(xml, "nonDerivativeTransaction").map((t) => {
    const code = val(first(t, "transactionCoding") || "", "transactionCode");
    const ad = val(t, "transactionAcquiredDisposedCode");
    return {
      date: (val(t, "transactionDate") || "").slice(0, 10),
      code,
      shares: num(val(t, "transactionShares")),
      price: num(val(t, "transactionPricePerShare")),
      direction: ad === "A" ? "buy" : ad === "D" ? "sell" : null,
      ownedAfter: num(val(t, "sharesOwnedFollowingTransaction")),
      direct: val(t, "directOrIndirectOwnership") !== "I",
    };
  });
  const plan10b51 = flag(val(xml, "aff10b5One")) || /10b5-1/i.test(String(xml));
  return { issuerTicker: (val(issuer, "issuerTradingSymbol") || "").toUpperCase(), owners, trades, plan10b51 };
}

// One parsed filing -> timeline events: one per open-market buy or sell day.
function toEvents(ticker, filing, parsed) {
  const owner = parsed.owners[0] || { name: "", role: "" };
  const keep = parsed.trades.filter((t) => (t.code === "P" || t.code === "S") && t.shares > 0);
  const byKey = new Map();
  for (const t of keep) {
    const k = `${t.code}|${t.date}`;
    const g = byKey.get(k) || { code: t.code, date: t.date, shares: 0, value: 0, priced: true, ownedAfter: null };
    g.shares += t.shares;
    if (t.price != null) g.value += t.shares * t.price; else g.priced = false;
    if (t.ownedAfter != null) g.ownedAfter = t.ownedAfter;
    byKey.set(k, g);
  }
  return [...byKey.values()].map((g) => {
    const buy = g.code === "P";
    const avg = g.priced && g.shares ? g.value / g.shares : null;
    const who = owner.name ? `${owner.name}${owner.role ? ` (${owner.role})` : ""}` : "An insider";
    const amt = g.priced ? ` for about $${Math.round(g.value).toLocaleString("en-US")}` : "";
    return {
      source: SOURCE, source_id: `${filing.accession}:${g.code}:${g.date}`, ticker, kind: "insider",
      title: `${who} ${buy ? "bought" : "sold"} ${Math.round(g.shares).toLocaleString("en-US")} shares${amt}${parsed.plan10b51 && !buy ? " (preset 10b5-1 plan)" : ""}`,
      event_date: g.date || filing.filingDate, filed_date: filing.filingDate, actor: owner.name || null,
      amount: g.priced ? Math.round(g.value) : null, direction: buy ? "buy" : "sell", url: filing.url,
      payload: { shares: g.shares, avgPrice: avg, ownedAfter: g.ownedAfter, role: owner.role, plan10b51: parsed.plan10b51, owners: parsed.owners.length },
    };
  });
}

// EDGAR lists the styled view (".../xslF345X05/doc.xml"); the raw XML is the same path without it.
const rawXmlUrl = (url) => String(url || "").replace(/\/xslF345X\d+\//, "/");

async function defaultFetchXml(url) {
  const r = await secFetch(url, { accept: "application/xml,text/xml,*/*" });
  if (!r.ok) throw new Error(`Form 4 ${r.status}`);
  return r.text();
}

async function collect({ symbols = null, now = new Date(), getFilings = sec.getAllRecentFilings, fetchXml = defaultFetchXml, maxFetch = MAX_FETCH_PER_RUN } = {}) {
  await ensure();
  const since = new Date(now.getTime() - BACKFILL_DAYS * DAY).toISOString().slice(0, 10);
  const list = [...(symbols || await trackedSymbols())];
  const todo = [];
  let failedLists = 0;
  for (const ticker of list) {
    let filings;
    try { filings = await getFilings(ticker); } catch { failedLists++; continue; }
    for (const f of filings || []) if (f.form === "4" && f.filingDate >= since && /\.xml$/i.test(f.url || "")) todo.push({ ticker, f });
  }
  if (failedLists && failedLists === list.length) throw new Error(`EDGAR returned nothing for all ${failedLists} symbols`);
  const seenRows = await adb.many("SELECT accession FROM form4_seen WHERE filed_date >= @since", { since });
  const seen = new Set(seenRows.map((r) => r.accession));
  const fresh = todo.filter(({ f }) => !seen.has(f.accession));
  fresh.sort((a, b) => b.f.filingDate.localeCompare(a.f.filingDate)); // newest first, so a capped run gets what matters
  const batch = fresh.slice(0, maxFetch);
  let rows = 0, failed = 0;
  for (const { ticker, f } of batch) {
    let parsed;
    try { parsed = parseForm4(await fetchXml(rawXmlUrl(f.url))); } catch { failed++; continue; }
    const events = toEvents(ticker, f, parsed);
    if (events.length) rows += await altEvents.put(events);
    await adb.run(`INSERT INTO form4_seen (accession, ticker, filed_date, trades, seen_at) VALUES (@accession, @ticker, @filed, @trades, @at)
      ON CONFLICT (accession) DO UPDATE SET trades = excluded.trades, seen_at = excluded.seen_at`,
    { accession: f.accession, ticker, filed: f.filingDate, trades: events.length, at: new Date().toISOString() });
  }
  const left = fresh.length - batch.length;
  const notes = [`${batch.length - failed} Form 4s read`];
  if (failed) notes.push(`${failed} failed`);
  if (left) notes.push(`${left} left for the next run`);
  return { rows, asOf: now.toISOString().slice(0, 10), message: notes.join(", ") };
}

define({
  name: "sec-form4",
  label: "Insider trades (Form 4)",
  source: "SEC EDGAR Form 4 filings",
  sourceUrl: "https://www.sec.gov/edgar/search/#/forms=4",
  everyMs: 2 * HOUR,
  delayMs: 6 * 60 * 1000,
  staleAfterMs: 2 * DAY,
  collect: () => collect(),
});

module.exports = { collect, parseForm4, toEvents, rawXmlUrl, SOURCE };
