-- Join links: use cap, and the token is stored as a sha256 (like invite tokens). Mirrors db.js. Idempotent.
SET search_path = app, facts, cache, public;
ALTER TABLE app.join_links ADD COLUMN IF NOT EXISTS maxUses integer;
UPDATE app.join_links SET token = encode(sha256(convert_to(token, 'UTF8')), 'hex') WHERE length(token) <> 64;
INSERT INTO app.settings (key, value) VALUES ('joinLinksHashed', '1') ON CONFLICT (key) DO NOTHING;
