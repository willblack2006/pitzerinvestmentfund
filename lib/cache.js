const { AsyncLocalStorage } = require("node:async_hooks");
const adb = require("./db");
const { sqlNow } = require("./db/time");

// Per-request record of the oldest cached row a response was built from, so the API can say how
// old its data is (see the x-pif-data-as-of header in server.js).
const requestAge = new AsyncLocalStorage();
function note(fetchedAt) {
  const store = requestAge.getStore();
  if (store && fetchedAt && (!store.oldest || fetchedAt < store.oldest)) store.oldest = fetchedAt;
}

// The expiry index lives in db.js on SQLite; on Postgres the migrations own the schema.
let indexReady = false;
async function ensureIndex() {
  if (indexReady || adb.driver !== "sqlite") return;
  indexReady = true;
  try { await adb.exec("CREATE INDEX IF NOT EXISTS api_cache_expires ON api_cache (expires_at)"); } catch { indexReady = false; }
}

// An expired row is kept this long past its expiry so it can stand in when the source is down
// (rate limited, timing out). Past this the data is too old to show as if it were current.
const STALE_GRACE_MS = 3 * 24 * 3600 * 1000;

async function read(key, { allowStale = false } = {}) {
  await ensureIndex();
  const row = await adb.one("SELECT payload, expires_at, fetched_at FROM api_cache WHERE cache_key = ?", [key]);
  if (!row) return null;
  const expiresAt = new Date(row.expires_at + "Z").getTime();
  const now = Date.now();
  if (expiresAt <= now && !(allowStale && now - expiresAt <= STALE_GRACE_MS)) return null;
  try {
    const value = JSON.parse(row.payload);
    note(row.fetched_at && new Date(row.fetched_at + "Z").toISOString());
    return value;
  } catch {
    return null;
  }
}

async function getCached(key) {
  return read(key);
}

async function setCached(key, payload, ttlSeconds, source) {
  // undefined has no JSON form; storing it would write the string "undefined" and break every read.
  if (payload === undefined) return;
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString().replace("Z", "");
  await ensureIndex();
  await adb.run(`
    INSERT INTO api_cache (cache_key, payload, fetched_at, expires_at, source)
    VALUES (@key, @payload, @now, @expiresAt, @source)
    ON CONFLICT(cache_key) DO UPDATE SET
      payload = excluded.payload, fetched_at = excluded.fetched_at,
      expires_at = excluded.expires_at, source = excluded.source
  `, { key, payload: JSON.stringify(payload), now: sqlNow(), expiresAt, source });
}

const inflight = new Map();

/**
 * Fetches `key` from cache, or calls `fetcher()` and caches the result for `ttlSeconds`.
 * Concurrent callers for the same key share one fetch (a page and an agent asking for the same
 * thing no longer double the upstream calls). If the fetch fails and an expired copy from the
 * last few days exists, that copy is returned instead of an error; with no copy, the error
 * propagates (so Promise.allSettled call sites can degrade per-source).
 */
async function cached(key, ttlSeconds, source, fetcher) {
  const hit = await getCached(key);
  if (hit !== null) return hit;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    try {
      const value = await fetcher();
      await setCached(key, value, ttlSeconds, source);
      note(new Date().toISOString());
      return value;
    } catch (err) {
      const stale = await read(key, { allowStale: true });
      if (stale !== null) {
        console.warn(`[cache] ${key}: ${err.message}; serving the expired copy`);
        return stale;
      }
      throw err;
    }
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// Deletes rows that are past the stale grace window. Returns the number removed.
async function purgeExpired() {
  const cutoff = new Date(Date.now() - STALE_GRACE_MS).toISOString().replace("Z", "");
  return (await adb.run("DELETE FROM api_cache WHERE expires_at < ?", [cutoff])).changes;
}

module.exports = { requestAge, getCached, setCached, cached, purgeExpired, STALE_GRACE_MS };
