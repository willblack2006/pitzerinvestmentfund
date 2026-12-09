-- purgeExpired() (lib/scheduler.js) deletes by expires_at; without this index every pass scans the whole cache.
-- The SQLite side makes the same index in lib/cache.js (ensureIndex).
SET search_path = app, facts, cache, public;
CREATE INDEX IF NOT EXISTS api_cache_expires ON cache.api_cache (expires_at);
