// Refreshes the security master (lib/securityMaster.js) from SEC's ticker/exchange file and the
// Nasdaq Trader symbol directory. Once a day is plenty; listings change slowly.
const sm = require("../securityMaster");
const { secFetch } = require("../secFetch");
const { define, HOUR, DAY } = require("./index");

const SEC_URL = "https://www.sec.gov/files/company_tickers_exchange.json";
const NASDAQ_URLS = [
  ["https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt", "Nasdaq"],
  ["https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt", null],
];

async function collect({ fetchSec, fetchText } = {}) {
  fetchSec ||= async () => { const r = await secFetch(SEC_URL); if (!r.ok) throw new Error(`SEC ticker file: ${r.status}`); return r.json(); };
  fetchText ||= async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.text(); };
  const sec = sm.parseSecExchange(await fetchSec());
  const nasdaq = [];
  const notes = [];
  for (const [url, ex] of NASDAQ_URLS) {
    try { nasdaq.push(...sm.parseNasdaqTrader(await fetchText(url), { exchange: ex })); }
    catch (err) { notes.push(`Nasdaq Trader file skipped (${err.message})`); } // SEC alone is still useful
  }
  const rows = await sm.load({ sec, nasdaq });
  return { rows, asOf: new Date().toISOString().slice(0, 10), message: notes.join("; ") || `${sec.length} SEC + ${nasdaq.length} Nasdaq Trader rows` };
}

define({
  name: "security-master",
  label: "Security list",
  source: "SEC tickers + Nasdaq Trader symbol directory",
  sourceUrl: "https://www.sec.gov/files/company_tickers_exchange.json",
  everyMs: 12 * HOUR,
  delayMs: 60 * 1000,
  staleAfterMs: 3 * DAY,
  collect: async ({ lastOk }) => {
    if (lastOk && Date.now() - Date.parse(lastOk.finished_at) < 20 * HOUR) return { rows: 0, message: "Refreshed in the last day" };
    return collect();
  },
});

module.exports = { collect };
