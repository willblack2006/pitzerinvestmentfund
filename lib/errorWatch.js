// A basic error alert: when the server answers 5xx too often in a short window (the database down, a bug on a busy
// page), tell the admins once, then stay quiet for an hour. Counts live in memory, so a restart resets them. The
// host's health check (/healthz) and an external uptime monitor cover "the whole app is down"; this covers "it is up
// but failing".
const { notifyAdmins } = require("./adminAlert");

const WINDOW_MS = 10 * 60 * 1000, COOLDOWN_MS = 60 * 60 * 1000;
const threshold = () => Math.max(3, parseInt(process.env.ERROR_ALERT_THRESHOLD, 10) || 10);
const hits = [];
let lastAlert = 0;

// Only real server faults count: 500 and 503. A 502 (a data source we call is down) and anything a route flags
// with res.locals.upstream = true are not our errors. Records one error; returns true when this one tripped an alert.
async function record({ path = "", status = 500, now = Date.now() } = {}) {
  hits.push({ at: now, path, status });
  while (hits.length && now - hits[0].at > WINDOW_MS) hits.shift();
  if (hits.length < threshold() || now - lastAlert < COOLDOWN_MS) return false;
  lastAlert = now;
  const byPath = {};
  for (const h of hits) byPath[h.path] = (byPath[h.path] || 0) + 1;
  const top = Object.entries(byPath).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([p, n]) => `${p || "/"} (${n})`).join(", ");
  await notifyAdmins({ title: `The server returned ${hits.length} errors in 10 minutes`, body: `Most from: ${top}. Check the Render logs and Data health.` });
  return true;
}

const counts = (res) => (res.statusCode === 500 || res.statusCode === 503) && !res.locals?.upstream;

function middleware(req, res, next) {
  res.on("finish", () => { if (counts(res)) record({ path: String(req.path).replace(/\/\d+/g, "/:id").slice(0, 80), status: res.statusCode }).catch(() => {}); });
  next();
}

const _reset = () => { hits.length = 0; lastAlert = 0; };
module.exports = { middleware, record, counts, _reset };
