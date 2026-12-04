const adb = require("./db");

const NUMERIC = new Set(["maxPositionPct", "maxSectorPct", "minPositions", "maxPositions", "minCashPct", "cash", "voteThresholdPct", "voteQuorum", "aiMonthlyCapUsd", "aiMemberDailyUsd", "aiRunCapUsd"]);
// Investment-policy limits are optional: stored as "" when not set, returned as null, and
// skipped by the compliance checks.
const OPTIONAL = new Set(["maxPositionPct", "maxSectorPct", "minPositions", "maxPositions", "minCashPct"]);

async function getSettings() {
  const out = {};
  // Aliased because Turso stores this column as "KEY" (it upper-cases the keyword), and
  // result rows use the stored spelling unless renamed.
  for (const { key, value } of await adb.many("SELECT key AS key, value AS value FROM settings")) {
    if (OPTIONAL.has(key) && value === "") out[key] = null;
    else out[key] = NUMERIC.has(key) ? Number(value) : value;
  }
  return out;
}

async function setSettings(patch) {
  const entries = Object.entries(patch).filter(([k]) => NUMERIC.has(k) || k === "benchmark");
  // One statement, so it is atomic on its own; inside the ledger's adb.tx it joins that transaction.
  if (entries.length) {
    await adb.run(
      `INSERT INTO settings (key, value) VALUES ${entries.map(() => "(?, ?)").join(", ")} ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      entries.flatMap(([k, v]) => [k, v === null ? "" : String(v)]),
    );
  }
  return getSettings();
}

module.exports = { getSettings, setSettings, OPTIONAL };
