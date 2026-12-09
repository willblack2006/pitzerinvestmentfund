// Fama-French daily factor returns (FD-3) from Ken French's free data library: the 3-factor file and the
// momentum file, each a zip holding one CSV. Cached in factor_returns (series 'ff3' and 'mom'), keeping the
// last ~6 years. Weekly run through the collector registry (job lock via lib/platform/jobs). Source terms: free
// for research use, cite the library; rows are redistributable-neutral factor data, not vendor-licensed.
const adb = require("../db");
const model = require("../factorModel");
const { define, DAY } = require("./index");

const KEEP_DAYS = 6 * 366;
const SERIES = { ff3: { cols: 4, keys: ["mkt_rf", "smb", "hml", "rf"] }, mom: { cols: 1, keys: ["mom"] } };

async function download(url, fetchImpl) {
  const res = await (fetchImpl || fetch)(url, { headers: { "User-Agent": "PIF research collector" }, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`Ken French library returned ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function collect({ fetchImpl, now = new Date() } = {}) {
  const cutoff = new Date(now.getTime() - KEEP_DAYS * DAY).toISOString().slice(0, 10);
  const asOf = now.toISOString();
  let rows = 0, latest = null;
  for (const [series, def] of Object.entries(SERIES)) {
    const text = model.unzipFirst(await download(model.URLS[series], fetchImpl)).toString("latin1");
    const parsed = model.parseFrenchCsv(text, def.cols).filter((r) => r.day >= cutoff);
    if (!parsed.length) throw new Error(`No usable rows in the ${series} file.`);
    await adb.tx(async (t) => {
      for (const r of parsed) {
        const v = Object.fromEntries(def.keys.map((k, i) => [k, r.values[i]]));
        await t.run(`INSERT INTO factor_returns (day, series, mkt_rf, smb, hml, rf, mom, source, as_of) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (day, series) DO UPDATE SET mkt_rf = excluded.mkt_rf, smb = excluded.smb, hml = excluded.hml, rf = excluded.rf, mom = excluded.mom, as_of = excluded.as_of`,
        [r.day, series, v.mkt_rf ?? null, v.smb ?? null, v.hml ?? null, v.rf ?? null, v.mom ?? null, "Kenneth R. French Data Library", asOf]);
      }
      await t.run("DELETE FROM factor_returns WHERE series = ? AND day < ?", [series, cutoff]);
    });
    rows += parsed.length;
    if (series === "ff3") latest = parsed.at(-1).day;
  }
  return { rows, asOf: latest, message: `Factors through ${latest}` };
}

define({
  name: "french-factors", label: "Fama-French factors", source: "Kenneth R. French Data Library (Dartmouth)",
  sourceUrl: "https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/data_library.html",
  everyMs: 7 * DAY, staleAfterMs: 21 * DAY, delayMs: 10 * 60 * 1000,
  collect: () => collect(),
});

module.exports = { collect };
