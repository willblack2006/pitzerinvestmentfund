const express = require("express");
const adb = require("../lib/db");
const { requireSignedIn, requireAi } = require("../middleware/auth");
const { getCached, setCached } = require("../lib/cache");
const finnhub = require("../lib/sources/finnhub");
const ai = require("../lib/sources/openai");
const { parseTriageResponse, topItems, headlineKey } = require("../lib/newsTriage");

const router = express.Router();
router.param("symbol", require("../lib/symbol").symbolParam);
const TTL = 7 * 24 * 60 * 60; // a headline's score never changes; keep it a week to bound cache growth

// Scores whichever of `news` aren't already cached (one batched AI call per symbol),
// caches each result by headline key, and returns every headline with its score attached.
async function triageSymbol(symbol, news) {
  const results = news.map((n) => ({ ...n, key: headlineKey(symbol, n.url || n.headline) }));
  const uncached = [];
  for (const n of results) if (!(await getCached(`news_triage_${n.key}`))) uncached.push(n);
  if (uncached.length) {
    const text = await ai.triageHeadlines(symbol, uncached.map((n) => n.headline));
    const parsed = parseTriageResponse(text, uncached.length, { strict: true });
    if (parsed) for (const [i, n] of uncached.entries()) await setCached(`news_triage_${n.key}`, parsed[i], TTL, "news_triage");
    try { if (parsed) uncached.forEach((n, i) => { if (parsed[i].materiality >= 7) require("../lib/platform/bus").emit("news_high", { symbol, headline: n.headline, url: n.url, materiality: parsed[i].materiality, direction: parsed[i].direction, key: n.key }); }); } catch { /* agent triggers are optional */ }
  }
  return Promise.all(results.map(async (n) => ({ ...n, ...((await getCached(`news_triage_${n.key}`)) || { materiality: null, direction: null, reason: null }) })));
}

// Read-only: whatever's already cached for this symbol (never triggers an AI call).
router.get("/research/:symbol/news-triage", async (req, res) => {
  const symbol = req.params.symbol.toUpperCase().trim();
  try {
    const news = finnhub.apiKey() ? await finnhub.getCompanyNews(symbol) : [];
    const scored = await Promise.all(news.map(async (n) => ({ ...n, ...((await getCached(`news_triage_${headlineKey(symbol, n.url || n.headline)}`)) || { materiality: null, direction: null, reason: null }) })));
    res.json({ symbol, items: scored, top: topItems(scored.filter((n) => n.materiality !== null), 5), aiEnabled: ai.configured() });
  } catch (err) {
    res.json({ symbol, items: [], top: [], error: err.message, aiEnabled: ai.configured() });
  }
});

// Triggers scoring for this symbol (costs API credit; edit-unlocked only).
router.post("/research/:symbol/news-triage", requireAi, async (req, res) => {
  const symbol = req.params.symbol.toUpperCase().trim();
  if (!ai.configured()) return res.status(503).json({ error: "News triage needs OPENAI_API_KEY set on the server." });
  try {
    const news = finnhub.apiKey() ? await finnhub.getCompanyNews(symbol) : [];
    if (!news.length) return res.json({ symbol, items: [], top: [] });
    const scored = await triageSymbol(symbol, news);
    res.json({ symbol, items: scored, top: topItems(scored, 5) });
  } catch (err) {
    res.status(502).json({ error: `Triage failed: ${err.message}` });
  }
});

// Daily bulk trigger across every holding (edit-unlocked only; one batched call per symbol).
router.post("/news-triage/run", requireAi, async (req, res) => {
  if (!ai.configured()) return res.status(503).json({ error: "News triage needs OPENAI_API_KEY set on the server." });
  if (!finnhub.apiKey()) return res.status(503).json({ error: "News triage needs FINNHUB_API_KEY set on the server." });
  const positions = (await adb.many("SELECT symbol FROM positions")).map((r) => r.symbol);
  const results = await Promise.allSettled(positions.map(async (sym) => {
    const news = await finnhub.getCompanyNews(sym);
    const scored = news.length ? await triageSymbol(sym, news) : [];
    return { symbol: sym, top: topItems(scored, 3) };
  }));
  const bySymbol = results.map((r, i) => (r.status === "fulfilled" ? r.value : { symbol: positions[i], error: r.reason?.message || String(r.reason) }));
  res.json({ bySymbol, generatedAt: new Date().toISOString() });
});

module.exports = router;
