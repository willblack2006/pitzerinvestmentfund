-- Per-feature model routes. Mirrors lib/schema/llmRoutes.js.
SET search_path = app, facts, cache, public;
CREATE TABLE app.llm_routes (
  feature text COLLATE "C" PRIMARY KEY,
  tier text COLLATE "C" NOT NULL,
  provider text COLLATE "C" NOT NULL,
  model text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL CHECK (status IN ('promoted','rejected','demoted')),
  pass_rate double precision,
  cases integer NOT NULL DEFAULT 0,
  eval_at text COLLATE "C" NOT NULL,
  note text COLLATE "C"
);
