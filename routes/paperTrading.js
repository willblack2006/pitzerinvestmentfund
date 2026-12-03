const express = require("express");
const adb = require("../lib/db");
const { sqlNow } = require("../lib/db/time");
const { requireSignedIn, requireAdmin, optionalMember } = require("../middleware/auth");
const { benchmarkFor } = require("../lib/prefs");
const { getSettings } = require("../lib/settings");
const { HORIZONS, DEFAULT_RULES } = require("../lib/paperTrading");
const S = require("../lib/paperSeason");

const router = express.Router();
const intId = (v) => (Number.isSafeInteger(Number(v)) ? Number(v) : -1); // a non-numeric id matches nothing (Postgres would throw)
const fail = (res, e) => res.status(e.status || 500).json({ error: e.message });

router.get("/paper/seasons", async (req, res) => {
  await S.currentSeason();
  res.json(await adb.many("SELECT * FROM paper_seasons ORDER BY id DESC"));
});

// Leaderboard for a season (default: the open one), plus the signed-in member's portfolio.
router.get("/paper", optionalMember, async (req, res) => {
  const open = await S.currentSeason();
  const season = req.query.season ? await adb.one("SELECT * FROM paper_seasons WHERE id = ?", [intId(req.query.season)]) : open;
  if (!season) return res.status(404).json({ error: "Season not found." });
  try { await S.fillPending(); } catch { /* fills retry on the next visit or scheduler tick */ }
  let bench;
  try { bench = await benchmarkFor(req); } catch { bench = (await getSettings()).benchmark; }
  const st = await S.standings(season, { viewerId: req.member?.id || null, bench });
  res.json({ season, isOpen: season.id === open.id, horizons: HORIZONS, ...st, mine: st.mine && { member: req.member.name, ...st.mine } });
});

// Market order. While the market is open it fills at the live price; otherwise it waits for the
// next session's opening price. Every order needs a reason.
router.post("/paper/trades", requireSignedIn, async (req, res) => {
  try {
    const t = await S.placeOrder(await S.currentSeason(), req.member, req.body || {});
    res.status(201).json(t);
  } catch (e) { fail(res, e); }
});

// Cancel one of your orders that's still waiting for the open.
router.delete("/paper/trades/:id", requireSignedIn, async (req, res) => {
  try { await S.cancelOrder(req.member.id, req.params.id); res.status(204).end(); } catch (e) { fail(res, e); }
});

// End the open season and start a new one (each semester). Past seasons stay viewable.
// Admins can set this season's rules; anything left out uses the defaults.
router.post("/paper/seasons", requireAdmin, async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || "").trim() || await S.semesterName();
  const num = (k, { min = 0, max = Infinity } = {}) => {
    if (b[k] === undefined || b[k] === "" || b[k] === null) return DEFAULT_RULES[k];
    const v = Number(b[k]);
    if (!Number.isFinite(v) || v < min || v > max) throw Object.assign(new Error(`${k} must be between ${min} and ${max}.`), { status: 400 });
    return v;
  };
  let rules, startingCash;
  try {
    startingCash = b.startingCash === undefined || b.startingCash === "" ? 100000 : Number(b.startingCash);
    if (!(startingCash > 0)) throw Object.assign(new Error("Starting cash must be a positive number."), { status: 400 });
    rules = { feeBps: num("feeBps", { max: 500 }), minHoldings: num("minHoldings", { max: 30 }), maxPositionPct: num("maxPositionPct", { min: 1, max: 100 }), minPrice: num("minPrice", { max: 1000 }), minMarketCap: num("minMarketCap") };
  } catch (e) { return fail(res, e); }
  if (name.length > 60) return res.status(400).json({ error: "Season name is too long." });
  await adb.run("UPDATE paper_trades SET status = 'cancelled', cancelReason = 'The season ended.' WHERE status = 'pending'");
  await adb.run("UPDATE paper_seasons SET endedAt = ? WHERE endedAt IS NULL", [sqlNow()]);
  const created = await adb.one("INSERT INTO paper_seasons (name, startingCash, feeBps, minHoldings, maxPositionPct, minPrice, minMarketCap) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *", [name, startingCash, rules.feeBps, rules.minHoldings, rules.maxPositionPct, rules.minPrice, rules.minMarketCap]);
  res.status(201).json(created);
});

module.exports = router;
