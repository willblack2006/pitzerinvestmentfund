-- One-time unit corrections from the 2026-12-09 diagnostics file. Idempotent. Mirrors lib/schema/zDataUnits.js.
SET search_path = app, facts, cache, public;
UPDATE cache.screen_history SET market_cap = market_cap * 1000000 WHERE market_cap > 0 AND market_cap < 10000000;
UPDATE facts.thirteenf_filers SET totalValue = totalValue * 1000 WHERE (cik, period) IN (SELECT cik, period FROM facts.thirteenf_positions WHERE shares > 0 AND value > 0 GROUP BY cik, period HAVING SUM(value) < SUM(shares));
UPDATE facts.thirteenf_positions SET value = value * 1000 WHERE (cik, period) IN (SELECT cik, period FROM facts.thirteenf_positions WHERE shares > 0 AND value > 0 GROUP BY cik, period HAVING SUM(value) < SUM(shares));
