-- Screener snapshot: last vendor screener rows, overwritten per pull. Mirrors lib/schema/screen.js.
SET search_path = app, facts, cache, public;
CREATE TABLE cache.screen_snapshot (
  symbol text COLLATE "C" PRIMARY KEY,
  payload text COLLATE "C" NOT NULL,
  source text COLLATE "C" NOT NULL,
  as_of text COLLATE "C" NOT NULL,
  license text COLLATE "C" NOT NULL DEFAULT 'internal' CHECK (license IN ('internal','redistributable'))
);
