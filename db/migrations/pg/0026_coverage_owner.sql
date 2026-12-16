-- Coverage owner and last review per holding (wave 3A). Mirrors lib/schema/coverageOwner.js.
SET search_path = app, facts, cache, public;
CREATE TABLE app.coverage_owner (
  symbol text COLLATE "C" PRIMARY KEY,
  owner_id integer,
  owner_name text COLLATE "C" NOT NULL DEFAULT '',
  assigned_by text COLLATE "C" NOT NULL DEFAULT '',
  assigned_at text COLLATE "C",
  last_reviewed_at text COLLATE "C",
  reviewed_by_id integer,
  reviewed_by text COLLATE "C" NOT NULL DEFAULT ''
);
