// Default app settings, inserted once if missing (db.js on SQLite, lib/db/bootstrap.js on Postgres).
// Defaults (editable on the Settings page). Policy limits start unset ("") so the fund
// enters its own IPS rather than inheriting placeholder numbers.
const DEFAULT_SETTINGS = {
  maxPositionPct: "",
  maxSectorPct: "",
  minPositions: "",
  maxPositions: "",
  minCashPct: "",
  cash: "0",
  benchmark: "SPY",
  voteThresholdPct: "50",
  voteQuorum: "3",
  // AI spending caps in US dollars (lib/agents/budget.js): the fund-wide monthly cap stops new
  // agent runs once reached; the per-member daily cap applies to runs a member starts.
  aiMonthlyCapUsd: "25",
  aiMemberDailyUsd: "0.5",
  aiRunCapUsd: "1",
};

module.exports = { DEFAULT_SETTINGS };
