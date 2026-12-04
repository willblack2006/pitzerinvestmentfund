// A basic error alert: when the server answers 5xx too often in a short window (the database down, a bug on a busy
// page), tell the admins once, then stay quiet for an hour. Counts live in memory, so a restart resets them. The
// host's health check (/healthz) and an external uptime monitor cover "the whole app is down"; this covers "it is up
// but failing".
const adb = require("./db");
const { notify } = require("./notify");

const WINDOW_MS = 10 * 60 * 1000, COOLDOWN_MS = 60 * 60 * 1000;
const threshold = () => Math.max(3, parseInt(process.env.ERROR_ALERT_THRESHOLD, 10) || 10);
const hits = [];
let lastAlert = 0;

// Records one 5xx; returns true when this one tripped an alert.
async function record({ path = "", status = 500, now = Date.now() } = {}) {
  hits.push({ at: now, path, status });
  while (hits.length && now - hits[0].at > WINDOW_MS) hits.shift();
  if (hits.length < threshold() || now - lastAlert < COOLDOWN_MS) return false;
  lastAlert = now;
  const byPath = {};
  for (const h of hits) byPath[h.path] = (byPath[h.path] || 0) + 1;
  const top = Object.entries(byPath).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([p, n]) => `${p || "/"} (${n})`).join(", ");
  const admins = (await adb.many("SELECT id FROM members WHERE isAdmin = 1 AND active = 1")).map((r) => r.id);
  if (admins.length) await notify(admins, { type: "systemAlert", title: `The server returned ${hits.length} errors in 10 minutes`, body: `Most from: ${top}. Check the Render logs and Data health.`, link: "#/data-health" });
  return true;
}

function middleware(req, res, next) {
  res.on("finish", () => { if (res.statusCode >= 500) record({ path: String(req.path).replace(/\/\d+/g, "/:id").slice(0, 80), status: res.statusCode }).catch(() => {}); });
  next();
}

const _reset = () => { hits.length = 0; lastAlert = 0; };
module.exports = { middleware, record, _reset };
