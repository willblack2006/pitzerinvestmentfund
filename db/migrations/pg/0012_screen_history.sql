-- Daily compact rows from the Finviz universe pull. Mirrors lib/schema/screenHistory.js.
SET search_path = app, facts, cache, public;
CREATE TABLE cache.screen_history (
  day text COLLATE "C" NOT NULL,
  symbol text COLLATE "C" NOT NULL,
  price double precision,
  change_pct double precision,
  volume double precision,
  market_cap double precision,
  pe double precision,
  PRIMARY KEY (day, symbol)
);
CREATE INDEX screen_history_by_symbol ON cache.screen_history (symbol, day);
