// One-time unit corrections found in the 2026-12-09 diagnostics file. Idempotent: each UPDATE only matches data
// that is still in the old unit. Mirrors db/migrations/pg/0021_data_units.sql.
module.exports = function apply(db) {
  // Finviz exports market cap in millions; no company is worth $10T+ and none in the universe under $10M.
  db.exec("UPDATE screen_history SET market_cap = market_cap * 1000000 WHERE market_cap > 0 AND market_cap < 10000000");
  // 13F filings that still reported values in thousands: under $1 per share overall. Filer totals first.
  const bad = "SELECT cik, period FROM thirteenf_positions WHERE shares > 0 AND value > 0 GROUP BY cik, period HAVING SUM(value) < SUM(shares)";
  db.exec(`UPDATE thirteenf_filers SET totalValue = totalValue * 1000 WHERE (cik, period) IN (${bad})`);
  db.exec(`UPDATE thirteenf_positions SET value = value * 1000 WHERE (cik, period) IN (${bad})`);
};
