-- Events split by license (G10): redistributable rows live in facts.events, internal ones here.
-- app.alt_events is what readers use; writers insert into the matching table (see lib/altEvents).
SET search_path = app, facts, cache, public;

CREATE TABLE app.events_internal (LIKE facts.events INCLUDING DEFAULTS INCLUDING CONSTRAINTS);
ALTER TABLE app.events_internal ALTER COLUMN id DROP DEFAULT;
CREATE SEQUENCE app.events_internal_id_seq START 1000000000;
ALTER TABLE app.events_internal ALTER COLUMN id SET DEFAULT nextval('app.events_internal_id_seq');
ALTER TABLE app.events_internal ALTER COLUMN license SET DEFAULT 'internal';
CREATE INDEX events_internal_by_ticker ON app.events_internal (ticker, filed_date);
CREATE INDEX events_internal_by_kind ON app.events_internal (kind, filed_date);

CREATE VIEW app.alt_events AS
  SELECT * FROM facts.events
  UNION ALL
  SELECT * FROM app.events_internal;
