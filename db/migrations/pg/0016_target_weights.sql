-- Target weights per holding (or 'Cash'), percent of NAV including cash. Mirrors lib/schema/targetWeights.js.
SET search_path = app, facts, cache, public;
CREATE TABLE app.target_weights (
  symbol text COLLATE "C" PRIMARY KEY,
  target_pct double precision NOT NULL,
  updated_by text COLLATE "C" NOT NULL DEFAULT '',
  updated_at text COLLATE "C" NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'))
);
