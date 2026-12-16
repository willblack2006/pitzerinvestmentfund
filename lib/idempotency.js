// Idempotency-Key support for ledger-style POSTs. Middleware (after sign-in, so req.member is set): a repeat with
// the same key from the same member on the same route gets the original status and body back without running the
// handler. Only 2xx replies are stored, so a failed attempt can be fixed and retried. A twin request that arrives
// while the first is still running waits for it. Keys expire after 24h (pruned on write).
const adb = require("./db");
const { sqlNow } = require("./db/time");

const TTL_MS = 24 * 3600 * 1000;
const inflight = new Map(); // "member:key" -> promise settled when the first request ends

const keyOf = (req) => {
  const k = req.get("idempotency-key");
  return typeof k === "string" && /^[A-Za-z0-9._:-]{8,128}$/.test(k) ? k : null;
};

function idempotent() {
  return async (req, res, next) => {
    const key = keyOf(req);
    if (!key || !req.member) return next();
    try {
      const route = `${req.method} ${req.baseUrl}${req.path}`;
      const id = `${req.member.id}:${key}`;
      while (inflight.has(id)) await inflight.get(id);
      // Claim the key before any await so a parallel twin cannot slip past the lookup below (Postgres lookups yield).
      let release;
      inflight.set(id, new Promise((r) => (release = r)));
      const done = () => { if (inflight.get(id)) { inflight.delete(id); release(); } };
      res.on("close", done);
      let hit;
      try { hit = await adb.one("SELECT route, status, body FROM idempotency_keys WHERE member_id = ? AND idem_key = ?", [req.member.id, key]); }
      catch (e) { done(); throw e; }
      if (hit && hit.route === route) {
        res.set("Idempotent-Replay", "true");
        res.status(hit.status).type("application/json").send(hit.body);
        return done();
      }
      const send = res.json.bind(res);
      res.json = (body) => {
        const status = res.statusCode;
        if (status < 200 || status >= 300) return send(body);
        const text = JSON.stringify(body ?? null);
        Promise.resolve()
          .then(async () => {
            await adb.run("INSERT INTO idempotency_keys (idem_key, member_id, route, status, body) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING", [key, req.member.id, route, status, text]);
            await adb.run("DELETE FROM idempotency_keys WHERE created_at < ?", [sqlNow(Date.now() - TTL_MS)]);
          })
          .catch(() => {})
          .then(() => { send(body); });
        return res;
      };
      next();
    } catch (e) { next(e); }
  };
}

module.exports = { idempotent };
