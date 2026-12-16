const express = require("express");
const today = require("../lib/today");
const { SLOTS } = require("../lib/marketNews");
const adb = require("../lib/db");
const { requireSignedIn } = require("../middleware/auth");
const { getPrefs } = require("../lib/prefs");
const yahoo = require("../lib/sources/yahoo");
const finnhub = require("../lib/sources/finnhub");
const { replayLedger, valuePortfolio } = require("../lib/paperTrading");

const router = express.Router();

// Which editions exist for the last 4 weekdays, plus the requested one (or the latest).
// Read-only: never triggers a capture or an AI call.
router.get("/today/editions", async (req, res) => {
  const editions = await today.listEditions();
  const { date, slot } = req.query;
  let edition = null;
  if (date || slot) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "") || !SLOTS.some((s) => s.key === slot)) return res.status(400).json({ error: "Pass ?date=YYYY-MM-DD&slot=premarket|midday|postmarket" });
    if (!editions.some((d) => d.date === date)) return res.status(400).json({ error: "Editions are kept for today and the previous 3 weekdays." });
    edition = await today.getEdition(date, slot);
  } else {
    edition = await today.latestEdition();
  }
  // Editions saved before the share-class fix still hold the same story under GOOG and GOOGL.
  if (edition?.holdingNews) edition = { ...edition, holdingNews: require("../lib/marketNews").dedupeHoldingNews(edition.holdingNews) };
  res.json({
    editions,
    edition,
    liveHeadlines: edition || date ? null : await today.liveHeadlines(),
    aiEnabled: await today.recapEnabled(),
  });
});

// Live market numbers, sectors, movers, Fed and this week's events (not stored).
router.get("/today/live", async (req, res) => {
  try {
    res.json(await today.liveSide());
  } catch (err) {
    res.status(502).json({ error: `Live market data unavailable: ${err.message}` });
  }
});

// "For you" (signed in): your followed tickers, your notes, chat that needs you, pitches
// waiting for your vote and your paper portfolio's day. Each part fails soft on its own.
router.get("/today/foryou", requireSignedIn, async (req, res) => {
  const me = req.member;
  const tickers = ((await getPrefs(me.id)).myTickers || []).slice(0, 12);

  const season = await adb.one("SELECT * FROM paper_seasons WHERE endedAt IS NULL ORDER BY id DESC LIMIT 1");
  const paperState = season ? await replayLedger(await adb.many("SELECT * FROM paper_trades WHERE seasonId = ? AND memberId = ? AND status = 'filled' ORDER BY COALESCE(filledAt, createdAt), id", [season.id, me.id]), season.startingCash) : null;
  const paperSymbols = paperState?.positions.map((p) => p.symbol) || [];

  let quotes = {};
  try { if (tickers.length || paperSymbols.length) quotes = await yahoo.getQuotes([...tickers, ...paperSymbols]); } catch { /* prices unavailable */ }

  // Latest headline per followed ticker (Finnhub, cached 30 minutes per ticker).
  const news = {};
  await Promise.all(tickers.slice(0, 8).map(async (t) => {
    try { const n = (await finnhub.getCompanyNews(t, 3))[0]; if (n) news[t] = { headline: n.headline, url: n.url, source: n.source, datetime: n.datetime }; } catch { /* no key or no news */ }
  }));

  // GOOG and GOOGL carry the same headline: show it once, under the first ticker that has it.
  const usedNews = new Set();
  for (const t of tickers) {
    const n = news[t]; if (!n) continue;
    const k = String(n.url || n.headline).toLowerCase().replace(/[?#].*$/, "");
    if (usedNews.has(k)) delete news[t]; else usedNews.add(k);
  }

  const notes = (await adb.many("SELECT id, symbol, pageRef, pageTitle, body, quote, updatedAt FROM notes WHERE memberId = ? ORDER BY pinned DESC, updatedAt DESC LIMIT 3", [me.id]))
    .map((n) => ({ ...n, body: n.body.slice(0, 160), quote: n.quote.slice(0, 120) }));

  const lastRead = (await adb.one("SELECT lastReadId FROM chat_reads WHERE memberId = ?", [me.id]))?.lastReadId || 0;
  const unread = (await adb.one("SELECT COUNT(*) AS c FROM chat_messages WHERE id > ? AND memberId != ? AND deletedAt IS NULL", [lastRead, me.id])).c;
  const mentions = (await adb.many(`SELECT c.id, c.body, c.createdAt, m.name AS by FROM chat_messages c JOIN members m ON m.id = c.memberId
    WHERE c.id > ? AND c.deletedAt IS NULL AND (',' || replace(replace(c.mentions, '[', ''), ']', '') || ',') LIKE ? ORDER BY c.id DESC LIMIT 3`, [lastRead, `%,${me.id},%`]))
    .map((x) => ({ ...x, body: x.body.slice(0, 140) }));

  const toVote = await adb.many(`SELECT p.id, p.symbol, p.direction, p.title, p.author FROM pitches p
    WHERE p.status = 'voting' AND NOT EXISTS (SELECT 1 FROM votes v WHERE v.pitchId = p.id AND v.memberId = ?) ORDER BY p.id DESC LIMIT 5`, [me.id]);

  let paper = null;
  if (paperState && (paperState.positions.length || paperState.cash !== season.startingCash)) {
    const prices = Object.fromEntries(Object.entries(quotes).map(([k, q]) => [k, q.price]));
    const v = await valuePortfolio(paperState, prices, season.startingCash);
    const dayChange = paperState.positions.reduce((sum, p) => sum + (Number.isFinite(quotes[p.symbol]?.change) ? p.shares * quotes[p.symbol].change : 0), 0);
    paper = { season: season.name, totalValue: v.totalValue, returnPct: v.returnPct, dayChange: Math.round(dayChange * 100) / 100, positions: v.positions.length };
  }

  res.json({
    tickers: tickers.map((t) => ({ symbol: t, name: quotes[t]?.name || null, price: quotes[t]?.price ?? null, changePct: quotes[t]?.changePct ?? null, news: news[t] || null })),
    notes, chat: { unread, mentions }, toVote, paper,
  });
});

// The next planned meeting (today or later, Pacific calendar day), for the Today card. Meetings carry a date, not a
// time of day, so the card shows the day only.
router.get("/today/next-meeting", requireSignedIn, async (req, res) => {
  const day = require("../lib/pacific").ptDay();
  const m = await adb.one(`SELECT m.id, m.title, m.meeting_date, (SELECT COUNT(*) FROM meeting_items i WHERE i.meeting_id = m.id) AS items
    FROM meetings m WHERE m.status = 'planned' AND m.meeting_date >= ? ORDER BY m.meeting_date, m.id LIMIT 1`, [day]);
  res.json({ meeting: m ? { id: m.id, title: m.title, date: m.meeting_date, items: Number(m.items), link: `#/meetings/${m.id}` } : null, today: day, canAdd: !!req.member.isAdmin });
});

// Morning check-in: one ranked stack of cards (decisions, my names, the fund, one brief). No AI calls. Each section
// has its own deadline and falls back to empty (named in `degraded`), so a slow source never holds the page.
router.get("/today/check-in", requireSignedIn, async (req, res) => {
  try { res.json(await require("../lib/checkIn").build(req.member)); }
  catch (err) { res.status(500).json({ error: `Couldn't build the check-in: ${err.message}` }); }
});

// Snooze one check-in card for a day (stored in the member's prefs, cleaned of expired entries).
router.post("/today/check-in/snooze", requireSignedIn, async (req, res) => {
  const id = String(req.body?.id || "");
  if (!/^[A-Za-z0-9._:-]{1,80}$/.test(id)) return res.status(400).json({ error: "Say which card to snooze." });
  const { withSnooze } = require("../lib/checkIn");
  const { setPrefs } = require("../lib/prefs");
  const next = withSnooze((await getPrefs(req.member.id)).checkInSnoozed, id);
  await setPrefs(req.member.id, { checkInSnoozed: next });
  res.json({ id, until: next[id] });
});

// The sectors a member can pick for "my sector": the Allocation classification's names.
// symbol -> sector for the fund's holdings, watchlist and the member's follows (same classification as Allocation).
// Cached classification first; names it cannot classify within the deadline come back "" so the page can still draw.
router.get("/sectors/map", requireSignedIn, async (req, res) => {
  const sectors = require("../lib/sectors");
  const symbols = [...new Set([
    ...(await adb.many("SELECT symbol FROM positions")).map((r) => r.symbol),
    ...(await adb.many("SELECT symbol FROM watchlist")).map((r) => r.symbol),
    ...(((await getPrefs(req.member.id)).myTickers) || []),
  ].map((s) => String(s).toUpperCase()))];
  const m = await sectors.classify(symbols, { timeoutMs: 3000 });
  res.json({ map: Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.sector])), sectors: sectors.SECTORS });
});
router.get("/sectors", (req, res) => res.json({ sectors: require("../lib/sectors").SECTORS }));

module.exports = router;
