const express = require("express");
const adb = require("../lib/db");
const finnhub = require("../lib/sources/finnhub");
const yahoo = require("../lib/sources/yahoo");
const fred = require("../lib/sources/fred");
const fed = require("../lib/sources/fed");
const { buildCalendarEvents, toICS, quarterlyRebalanceDates } = require("../lib/calendar");

const router = express.Router();

async function gatherEvents(months) {
  const owned = (await adb.many("SELECT symbol FROM positions")).map((r) => r.symbol);
  const watched = (await adb.many("SELECT symbol FROM watchlist")).map((r) => r.symbol);
  const symbols = [...new Set([...owned, ...watched])];
  const windowStart = require("../lib/pacific").ptDay(); // member's day, Pacific
  const windowEnd = new Date(Date.now() + months * 31 * 864e5).toISOString().slice(0, 10);

  const [earningsR, exDivR, cpiR, jobsR, fomcR] = await Promise.allSettled([
    finnhub.apiKey() ? finnhub.getEarningsCalendar(symbols, windowStart, windowEnd) : Promise.resolve([]),
    Promise.all(symbols.map(async (s) => {
      try {
        const qs = await yahoo.getQuoteSummary(s);
        const d = qs.calendarEvents?.exDividendDate?.fmt;
        return d ? { symbol: s, date: d } : null;
      } catch { return null; }
    })).then((rows) => rows.filter(Boolean)),
    fred.getReleaseDates("cpi", { months }).catch(() => []),
    fred.getReleaseDates("jobs", { months }).catch(() => []),
    fed.getFomcCalendar(),
  ]);

  const events = buildCalendarEvents({
    earnings: earningsR.status === "fulfilled" ? earningsR.value : [],
    exDividends: exDivR.status === "fulfilled" ? exDivR.value : [],
    cpiDates: cpiR.status === "fulfilled" ? cpiR.value : [],
    jobsDates: jobsR.status === "fulfilled" ? jobsR.value : [],
    fomcDates: fomcR.status === "fulfilled" ? fomcR.value.meetingDates : [], // decision day of each two-day meeting
  }, { windowStart, windowEnd });

  return {
    events, windowStart, windowEnd, owned, watched,
    rebalanceDates: quarterlyRebalanceDates(new Date(windowStart), Math.ceil(months / 12) || 1).filter((d) => d <= windowEnd),
    fredConfigured: !!process.env.FRED_API_KEY,
    finnhubConfigured: finnhub.apiKey(),
  };
}

router.get("/calendar", async (req, res) => {
  const months = Math.min(12, Math.max(1, Number(req.query.months) || 3));
  try {
    res.json(await gatherEvents(months));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/calendar.ics", async (req, res) => {
  const months = Math.min(12, Math.max(1, Number(req.query.months) || 3));
  try {
    const { events } = await gatherEvents(months);
    res.set("Content-Type", "text/calendar; charset=utf-8");
    res.set("Content-Disposition", "attachment; filename=\"pitzer-fund-calendar.ics\"");
    res.send(toICS(events));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// CAL3: a subscribable, read-only .ics URL per member. Only a hash of the token is stored
// (member_prefs key icsToken); the URL is shown once when created. Rotating or deleting revokes it.
const crypto = require("crypto");
const { requireSignedIn } = require("../middleware/auth");
const { sqlNow } = require("../lib/db/time");
const hashTok = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");
const ICS_TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/;

router.get("/calendar/ics-token", requireSignedIn, async (req, res) => {
  const row = await adb.one("SELECT updatedAt AS at FROM member_prefs WHERE memberId = ? AND key = 'icsToken'", [req.member.id]);
  res.json({ active: !!row, createdAt: row?.at || null });
});
router.post("/calendar/ics-token", requireSignedIn, async (req, res) => {
  const token = crypto.randomBytes(32).toString("base64url");
  await adb.run(`INSERT INTO member_prefs (memberId, key, value, updatedAt) VALUES (?, 'icsToken', ?, ?)
    ON CONFLICT(memberId, key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt`, [req.member.id, JSON.stringify(hashTok(token)), sqlNow()]);
  res.json({ active: true, path: `/api/calendar/feed/${token}.ics` });
});
router.delete("/calendar/ics-token", requireSignedIn, async (req, res) => {
  await adb.run("DELETE FROM member_prefs WHERE memberId = ? AND key = 'icsToken'", [req.member.id]);
  res.json({ active: false });
});
// Public by design (calendar apps can't sign in): the unguessable token is the credential.
router.get("/calendar/feed/:token.ics", async (req, res) => {
  const token = req.params.token;
  const row = ICS_TOKEN_RE.test(token) ? await adb.one("SELECT p.memberId AS memberId FROM member_prefs p JOIN members m ON m.id = p.memberId WHERE p.key = 'icsToken' AND p.value = ? AND m.active = 1", [JSON.stringify(hashTok(token))]) : null;
  if (!row) return res.status(404).type("text/plain").send("Not found");
  try {
    const { events } = await gatherEvents(6);
    res.set("Content-Type", "text/calendar; charset=utf-8");
    res.set("Cache-Control", "private, max-age=900");
    res.send(toICS(events));
  } catch (err) {
    res.status(500).type("text/plain").send("Calendar unavailable");
  }
});

module.exports = router;
