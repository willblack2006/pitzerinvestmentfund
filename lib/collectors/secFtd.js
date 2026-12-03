// SEC fails-to-deliver into wh.alt_series (public-data rebuild plan step 2.6). The SEC posts one
// zip per half month (cnsfailsYYYYMMa.zip for the 1st-15th, ...b.zip for the rest) about two
// weeks after the period ends. Each holds one pipe-delimited file:
//   SETTLEMENT DATE|CUSIP|SYMBOL|QUANTITY (FAILS)|DESCRIPTION|PRICE
// Series (source "sec_ftd"): ftd_shares and ftd_price per symbol and settlement date. One marker
// row per file (entity "_file", metric "rows", dated by period start) records that it was read.
// Fetches go through the shared SEC limit.
const adb = require("../db");
const warehouse = require("../warehouse");
const { secFetch } = require("../secFetch");
const { unzipEntry } = require("../sources/houseDisclosures");
const { putRows } = require("./finraOtc");
const { define, HOUR, DAY } = require("./index");
const { trackedSymbols, wholeMarket } = require("./universe");

const SOURCE = "sec_ftd";
const BASE = "https://www.sec.gov/files/data/fails-deliver-data";

// The half-month periods that should be posted by `now` (ended 10+ days ago), newest first.
function recentPeriods(now = new Date(), n = 6) {
  const out = [];
  let y = now.getUTCFullYear(), m = now.getUTCMonth() + 1, half = now.getUTCDate() > 15 ? "b" : "a";
  while (out.length < n) {
    const start = `${y}-${String(m).padStart(2, "0")}-${half === "a" ? "01" : "16"}`;
    const end = half === "a" ? new Date(Date.UTC(y, m - 1, 15)) : new Date(Date.UTC(y, m, 0));
    if (now.getTime() - end.getTime() >= 10 * DAY) out.push({ key: `${y}${String(m).padStart(2, "0")}${half}`, start });
    if (half === "b") half = "a"; else { half = "b"; m--; if (!m) { m = 12; y--; } }
  }
  return out;
}

// File text -> alt_series rows for kept symbols. Pure.
function parseFtd(text, keep = null) {
  const lines = String(text).split(/\r?\n/);
  const header = (lines[0] || "").split("|").map((h) => h.trim().toUpperCase());
  const at = (re) => header.findIndex((h) => re.test(h));
  const iDate = at(/SETTLEMENT/), iSym = at(/^SYMBOL/), iQty = at(/QUANTITY/), iPx = at(/^PRICE/);
  if (iDate < 0 || iSym < 0 || iQty < 0) throw new Error("Fails-to-deliver file has an unexpected header");
  const rows = [];
  for (const line of lines.slice(1)) {
    const f = line.split("|");
    const d = /^(\d{4})(\d{2})(\d{2})$/.exec((f[iDate] || "").trim());
    const sym = (f[iSym] || "").trim().toUpperCase();
    const qty = Number((f[iQty] || "").trim());
    if (!d || !sym || !Number.isFinite(qty)) continue; // trailer lines
    if (keep && !keep.has(sym)) continue;
    const date = `${d[1]}-${d[2]}-${d[3]}`;
    rows.push({ source: SOURCE, entity: sym, metric: "ftd_shares", date, value: qty });
    const px = Number((f[iPx] || "").trim());
    if (iPx >= 0 && Number.isFinite(px) && px > 0) rows.push({ source: SOURCE, entity: sym, metric: "ftd_price", date, value: px });
  }
  return rows;
}

async function defaultFetchText(key) {
  const r = await secFetch(`${BASE}/cnsfails${key}.zip`, { accept: "application/zip,*/*" });
  if (r.status === 404) return null; // not posted yet
  if (!r.ok) throw new Error(`SEC fails-to-deliver ${key}: ${r.status}`);
  return unzipEntry(Buffer.from(await r.arrayBuffer()), null).toString("latin1");
}

async function collect({ now = new Date(), fetchText = defaultFetchText, all = wholeMarket(), symbols = null } = {}) {
  await warehouse.attach();
  const periods = recentPeriods(now);
  const done = new Set((await adb.many(`SELECT date FROM alt_series WHERE source = @s AND entity = '_file' AND metric = 'rows' AND date >= @since`,
    { s: SOURCE, since: periods[periods.length - 1].start })).map((r) => r.date));
  const keep = all ? null : new Set([...(symbols || await trackedSymbols())].map((s) => String(s).toUpperCase()));
  let rows = 0, read = 0, pending = 0, asOf = null;
  for (const p of periods) {
    if (done.has(p.start)) continue;
    const text = await fetchText(p.key);
    if (text == null) { pending++; continue; }
    const batch = parseFtd(text, keep);
    rows += await putRows([...batch, { source: SOURCE, entity: "_file", metric: "rows", date: p.start, value: batch.length }]) - 1;
    read++;
    for (const r of batch) if (!asOf || r.date > asOf) asOf = r.date;
  }
  const notes = [`${read} file${read === 1 ? "" : "s"} read`];
  if (pending) notes.push(`${pending} not posted yet`);
  return { rows, asOf, message: notes.join(", ") };
}

define({
  name: "sec-fails-to-deliver",
  label: "Fails-to-deliver",
  source: "SEC fails-to-deliver data",
  sourceUrl: "https://www.sec.gov/data-research/sec-markets-data/fails-deliver-data",
  everyMs: 12 * HOUR,
  delayMs: 18 * 60 * 1000,
  staleAfterMs: 25 * DAY,
  collect: () => collect(),
});

module.exports = { collect, parseFtd, recentPeriods, SOURCE };
