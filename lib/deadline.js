// Per-request deadline with a stale fallback. Slow endpoints (they wait on Yahoo/SEC) answer with the last good
// response for the same URL when the computation takes longer than the deadline, and let the computation finish in
// the background to refresh that copy. With no saved copy yet we keep waiting rather than fail.
// Saved copies are per member (the key starts with the member id, so one member never sees another's numbers and a
// changed preference, e.g. benchmark, drops that member's copies) and expire after STALE_MAX_AGE_MS (30 min,
// override with DEADLINE_STALE_MAX_MS): past that, a slow request answers 504 rather than showing old figures.
//   router.get("/cockpit", deadline(), handler)
// A stale answer carries header `x-pif-stale: 1` and body fields `stale: true, staleAsOf: <iso>`.
const MAX_ENTRIES = 300;
const last = new Map(); // key -> { body, at }

const maxAgeMs = () => { const n = parseInt(process.env.DEADLINE_STALE_MAX_MS, 10); return n > 0 ? n : 30 * 60 * 1000; };
const memberKey = (req) => `m${req.member?.id ?? req._member?.id ?? "anon"}|${req.originalUrl}`;
// Drop every saved copy for one member (their preferences changed).
const forgetMember = (id) => { const p = `m${id}|`; for (const k of [...last.keys()]) if (k.startsWith(p)) last.delete(k); };

const deadlineMs = () => { const n = parseInt(process.env.REQUEST_DEADLINE_MS, 10); return n > 0 ? n : 5000; };

function remember(key, body, at = Date.now()) {
  if (!body || typeof body !== "object" || Array.isArray(body)) { if (!Array.isArray(body)) return; }
  last.delete(key);
  last.set(key, { body, at });
  while (last.size > MAX_ENTRIES) last.delete(last.keys().next().value);
}

function staleBody(saved) {
  if (Array.isArray(saved.body)) return saved.body; // arrays can't carry fields; header still flags it
  return { ...saved.body, stale: true, staleAsOf: new Date(saved.at).toISOString() };
}

function deadline({ ms, keyOf = memberKey } = {}) {
  return (req, res, next) => {
    const key = keyOf(req);
    const json = res.json.bind(res);
    let answeredStale = false;
    res.json = (body) => {
      if (answeredStale) { if (res.statusCode < 300) remember(key, body); return res; } // background refresh
      clearTimeout(timer);
      if (res.statusCode < 300) remember(key, body);
      return json(body);
    };
    const timer = setTimeout(() => {
      const saved = last.get(key);
      if (!saved || res.headersSent || res.writableEnded) return; // nothing to fall back on: keep waiting
      if (Date.now() - saved.at > maxAgeMs()) { // too old to show: say so, let the handler refresh the copy
        last.delete(key);
        answeredStale = true;
        res.statusCode = 504;
        json({ error: "This is taking longer than expected and the last saved copy is too old to show. Try again in a moment.", code: "timeout" });
        res.set = res.header = res.status = () => res;
        return;
      }
      answeredStale = true;
      res.statusCode = 200;
      res.set("x-pif-stale", "1");
      json(staleBody(saved));
      // the handler is still running: make its late header writes harmless
      res.set = res.header = res.status = () => res;
    }, ms || deadlineMs());
    timer.unref?.();
    res.on("close", () => clearTimeout(timer));
    next();
  };
}

const _reset = () => last.clear();
module.exports = { deadline, remember, forgetMember, memberKey, _reset, _last: last };
