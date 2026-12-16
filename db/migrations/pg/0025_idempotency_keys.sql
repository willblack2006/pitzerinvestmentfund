-- Replay protection for ledger writes (Idempotency-Key header). Mirrors lib/schema/idempotency.js.
SET search_path = app, facts, cache, public;
CREATE TABLE app.idempotency_keys (
  idem_key text COLLATE "C" NOT NULL,
  member_id integer NOT NULL,
  route text COLLATE "C" NOT NULL DEFAULT '',
  status integer NOT NULL,
  body text COLLATE "C" NOT NULL DEFAULT '',
  created_at text COLLATE "C" NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')),
  PRIMARY KEY (member_id, idem_key)
);
CREATE INDEX idempotency_keys_created ON app.idempotency_keys (created_at);
