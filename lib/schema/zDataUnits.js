// One-time unit corrections. Each step runs once and records a settings marker, so a restart never repeats it.
// Mirrors db/migrations/pg/0021_data_units.sql and 0022_data_units_repair.sql (Postgres tracks "once" in schema_migrations).
//
// History: this file used to multiply screen_history.market_cap by 1e6 for every row under $10M on EVERY boot. The Finviz
// ingest already stores dollars, so a company truly worth $1M-$10M was multiplied again on each restart (BENF showed
// $9.97T, 491 stocks above $1T). That step is gone. Existing databases already went through it on earlier boots, so no
// cap multiplication is needed here; the repair below undoes the damage.
module.exports = function apply(db) {
  const done = (k) => !!db.prepare("SELECT 1 AS x FROM settings WHERE key = ?").get(k);
  const mark = (k) => db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING").run(k, new Date().toISOString());

  if (!done("units_13f_thousands_fix")) {
    // 13F filings that still reported values in thousands: under $1 per share overall. Filer totals first.
    const bad = "SELECT cik, period FROM thirteenf_positions WHERE shares > 0 AND value > 0 GROUP BY cik, period HAVING SUM(value) < SUM(shares)";
    db.exec(`UPDATE thirteenf_filers SET totalValue = totalValue * 1000 WHERE (cik, period) IN (${bad})`);
    db.exec(`UPDATE thirteenf_positions SET value = value * 1000 WHERE (cik, period) IN (${bad})`);
    mark("units_13f_thousands_fix");
  }

  if (!done("units_cap_repair_2026_12")) {
    // Undo the repeated x1,000,000. An inflated row was a company worth under $10M (so under 1e13 after one x1e6) and
    // implies an impossible share count: market_cap / price above 1e11 shares. Real mega caps are $1T-$6T with
    // 1e9-3e10 shares (AAPL ~1.5e10, NVDA ~2.4e10), so they never match; inflated ones are penny and micro stocks
    // (a $10M company at $2 implies 5e12 shares). Rows with no price are left alone rather than guessed.
    db.exec("UPDATE screen_history SET market_cap = market_cap / 1000000 WHERE market_cap >= 100000000000 AND market_cap < 10000000000000 AND price > 0 AND market_cap / price > 100000000000");
    mark("units_cap_repair_2026_12");
  }

  if (!done("units_avgvol_thousands")) {
    // Finviz exports Average Volume in thousands (see lib/data/finviz.js volToShares); stored snapshots hold that raw value.
    db.exec("UPDATE screen_snapshot SET payload = json_set(payload, '$.avgVolume', json_extract(payload, '$.avgVolume') * 1000) WHERE json_valid(payload) AND json_type(payload, '$.avgVolume') IN ('integer', 'real')");
    mark("units_avgvol_thousands");
  }
};
