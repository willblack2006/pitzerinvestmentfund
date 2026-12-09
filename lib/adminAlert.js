// Tell every active admin something is wrong (a "systemAlert" notification). Used by errorWatch, the collector
// health check and the unhandled-rejection watch.
const adb = require("./db");
const { notify } = require("./notify");

async function notifyAdmins({ title, body, link = "#/data-health" }) {
  const admins = (await adb.many("SELECT id FROM members WHERE isAdmin = 1 AND active = 1")).map((r) => r.id);
  if (admins.length) await notify(admins, { type: "systemAlert", title, body, link });
  return admins.length;
}

// At most one alert per `everyMs` for a given key (in memory; a restart resets it).
const lastSent = new Map();
async function notifyAdminsLimited(key, everyMs, payload, now = Date.now()) {
  if (now - (lastSent.get(key) || 0) < everyMs) return false;
  lastSent.set(key, now);
  await notifyAdmins(payload);
  return true;
}

// process.on("unhandledRejection") hook: log, and tell the admins at most once per 10 minutes.
function onUnhandledRejection(err, now = Date.now()) {
  console.error("[unhandled rejection]", err?.stack || err);
  const msg = String(err?.message || err).slice(0, 200);
  return notifyAdminsLimited("unhandledRejection", 10 * 60 * 1000, { title: "A background task failed unexpectedly", body: `Unhandled rejection: ${msg}. Check the Render logs.`, link: "#/data-health" }, now).catch(() => false);
}

const _reset = () => lastSent.clear();
module.exports = { notifyAdmins, notifyAdminsLimited, onUnhandledRejection, _reset };
