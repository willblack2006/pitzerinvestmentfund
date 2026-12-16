-- One-time repairs, mirrors lib/schema/zDataUnits.js. Runs once (schema_migrations), never edit after applying.
-- 1) Undo the repeated x1,000,000 on micro-cap market caps: rows under 1e13 whose cap / price implies more than
--    1e11 shares (impossible; real mega caps imply 1e9-3e10). 2) Finviz Average Volume was stored in thousands; snapshot
--    rows are now shares.
SET search_path = app, facts, cache, public;
UPDATE cache.screen_history SET market_cap = market_cap / 1000000 WHERE market_cap >= 100000000000 AND market_cap < 10000000000000 AND price > 0 AND market_cap / price > 100000000000;
UPDATE cache.screen_snapshot SET payload = jsonb_set(payload::jsonb, '{avgVolume}', to_jsonb((payload::jsonb ->> 'avgVolume')::double precision * 1000))::text
  WHERE payload::jsonb ? 'avgVolume' AND jsonb_typeof(payload::jsonb -> 'avgVolume') = 'number';
