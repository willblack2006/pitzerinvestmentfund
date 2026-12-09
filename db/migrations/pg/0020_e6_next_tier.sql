-- E6 next tier: Fama-French factor cache (FD-3), learning path progress (FD-27). Mirrors lib/schema/e6.js.
SET search_path = app, facts, cache, public;
CREATE TABLE app.factor_returns (
  day text COLLATE "C" NOT NULL,
  series text COLLATE "C" NOT NULL,
  mkt_rf double precision,
  smb double precision,
  hml double precision,
  rf double precision,
  mom double precision,
  source text COLLATE "C" NOT NULL DEFAULT '',
  as_of text COLLATE "C" NOT NULL DEFAULT '',
  PRIMARY KEY (day, series)
);
CREATE TABLE app.learn_path_progress (
  member_id integer NOT NULL,
  path_id text COLLATE "C" NOT NULL,
  lesson_id text COLLATE "C" NOT NULL,
  completed_at text COLLATE "C" NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')),
  PRIMARY KEY (member_id, path_id, lesson_id)
);
