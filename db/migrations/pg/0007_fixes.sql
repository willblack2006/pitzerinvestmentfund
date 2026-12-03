-- Fixes to 0003/0005 found while porting the data layer.
SET search_path = app, facts, cache, public;

-- 0003 generated a mangled name for the Form 4 crawl-state table.
ALTER TABLE facts.form4_seen4_seen RENAME TO form4_seen;

-- 0005 copied events' columns but not its keys; put() upserts on (source, source_id).
ALTER TABLE app.events_internal ADD PRIMARY KEY (id), ADD CONSTRAINT events_internal_source_key UNIQUE (source, source_id);

-- Vendor estimate snapshots live in cache (7-day purge), not in facts.alt_series.
CREATE TABLE cache.estimate_snapshots (
  symbol text COLLATE "C" NOT NULL,
  as_of text COLLATE "C" NOT NULL,
  payload text COLLATE "C" NOT NULL,
  source text COLLATE "C" NOT NULL DEFAULT 'yahoo',
  fetched_at text COLLATE "C" NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')),
  PRIMARY KEY (symbol, as_of)
);
