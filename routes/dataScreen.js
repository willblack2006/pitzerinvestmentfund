const express = require("express");
const { requireSignedIn, requireAi } = require("../middleware/auth");
const adb = require("../lib/db");
const { screen, runScreen, parseFilters, fromParam, fromLegacy, fieldInfo } = require("../lib/data/screen");
const { configured, keyProblem } = require("../lib/data/finviz");
const { canExpose } = require("../lib/data/license");
const { marketOverview } = require("../lib/data/market");

const router = express.Router();
router.param("symbol", require("../lib/symbol").symbolParam);
const LEGACY = ["marketCap", "sector", "peMax", "dividendYieldMin", "avgVolumeMin", "priceMin"];

router.get("/data/status", requireSignedIn, (req, res) => {
  res.json({ finviz: { configured: configured(), problem: keyProblem() } });
});

// The stock screener. Runs on the stored universe (the nightly full Finviz pull) with exact thresholds.
//   f=<field>:<op>:<value> (repeatable, see lib/data/screen.js), sort=-marketCap, limit (max 500), offset (the license filter runs before paging)
//   The original keys (marketCap, sector, peMax, dividendYieldMin, avgVolumeMin, priceMin) still work.
router.get("/data/screen", requireSignedIn, async (req, res) => {
  const legacy = {};
  for (const k of LEGACY) if (req.query[k] !== undefined && req.query[k] !== "") legacy[k] = req.query[k];
  const { filters, errors } = parseFilters([...fromLegacy(legacy), ...[].concat(req.query.f || []).map(fromParam)]);
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  const offset = Math.max(Math.floor(Number(req.query.offset)) || 0, 0);
  const keep = (r) => canExpose(r, "members");
  const sort = String(req.query.sort || "-marketCap").slice(0, 40);
  const universe = req.query.universe === "all" ? "all" : "stocks";
  let out = await runScreen({ filters, sort, limit, offset, keep, universe });
  // Nothing stored yet but the key is set: one unfiltered pull stores the universe, then screen it.
  if (!out.total && configured()) {
    const pulled = await screen({}, { limit: 1 });
    out = await runScreen({ filters, sort, limit, offset, keep, universe });
    if (pulled.error) out.error = pulled.error;
  }
  const held = new Set((await adb.many("SELECT symbol FROM positions")).map((x) => x.symbol));
  const watched = new Set((await adb.many("SELECT symbol FROM watchlist")).map((x) => x.symbol));
  out.rows = out.rows.map((r) => ({ ...r, held: held.has(r.symbol), watching: watched.has(r.symbol) }));
  res.json({ ...out, filters, errors, sort, configured: configured() });
});

// The filter picker: every field, whether the stored pull has it, and the values of sector, industry and country.
router.get("/data/screen-fields", requireSignedIn, async (req, res) => {
  res.json(await fieldInfo());
});

// Plain-English screener: { text, current: ["pe:max:20", ...] } -> filters for the chips (lib/data/screenNl.js).
// The page then runs the screen through GET /data/screen like any other.
router.post("/data/screen-nl", requireAi, async (req, res) => {
  try {
    res.json(await require("../lib/data/screenNl").translate({ text: req.body?.text, current: req.body?.current || [], memberId: req.member.id }));
  } catch (err) {
    if (/OPENAI_API_KEY/.test(err.message)) return res.status(503).json({ error: "The plain-English screener needs the OpenAI key on the server. Filters still work." });
    if (err.status) return res.status(err.status).json({ error: err.message, code: err.code });
    console.error("[screen-nl]", err.message);
    res.status(502).json({ error: "Couldn't read that request just now. Try again, or add filters by hand." });
  }
});

router.get("/data/market", requireSignedIn, async (req, res) => {
  const out = await marketOverview();
  // ?range=1w|1m|3m adds the biggest movers over that window (needs a few days of stored history).
  if (req.query.range) out.movers = await require("../lib/data/market").moversOver(String(req.query.range));
  res.json(out);
});

// What the daily market scan agent reads: holdings and watchlist moves, breadth, failing data checks.
router.get("/data/market-scan", requireSignedIn, async (req, res) => {
  res.json(await require("../lib/data/marketScan").scan());
});

// The daily fund briefing (code only, stored data): moves, new events on held names, what is waiting.
router.get("/fund/briefing", requireSignedIn, async (req, res) => {
  res.json(await require("../lib/fundBriefing").build());
});

// One symbol from the universe (what the screener last saw), for the ticker page.
router.get("/data/ticker/:symbol", requireSignedIn, async (req, res) => {
  const sym = String(req.params.symbol || "").toUpperCase();
  if (!/^[A-Z0-9.\-]{1,12}$/.test(sym)) return res.status(400).json({ error: "Bad symbol." });
  const out = await screen({}, { limit: 5000 });
  const row = out.rows.find((r) => r.symbol === sym && canExpose(r, "members")) || null;
  res.json({ row, source: out.source, as_of: out.as_of, configured: out.configured, stale: out.stale, history: row ? await require("../lib/data/universe").history(sym, 90) : [], latest: await require("../lib/data/tickerLatest").tickerLatest(sym) });
});

module.exports = router;
