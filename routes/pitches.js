const express = require("express");
const { idempotent } = require("../lib/idempotency");
const adb = require("../lib/db");
const { sqlNow } = require("../lib/db/time");
const { requireSignedIn, optionalMember } = require("../middleware/auth");
const { getSettings } = require("../lib/settings");
const { latestPrices } = require("../lib/prices");
const { notify } = require("../lib/notify");
const { fitCheck } = require("../lib/pitchFit");
const portfolio = require("../lib/portfolio");
const yahoo = require("../lib/sources/yahoo");
const { readiness } = require("../lib/pitchReadiness");
const pitchReview = require("../lib/pitchReview");
const lifecycle = require("../lib/pitchLifecycle");

const router = express.Router();

// Writing a pitch needs an identity: a signed-in member (preferred), or the shared editor
// password with an explicit author name.
// Pitch rights: any signed-in member can write one; its author (or an admin) edits, opens,
// withdraws or deletes it; a portfolio manager or admin closes the vote; only a portfolio
// manager marks it executed (that's a real trade).
const isAuthor = (req, p) => (p.authorId != null ? p.authorId === req.member.id : p.author === req.member.name);
const isAuthorOrAdmin = (req, p) => req.member.isAdmin || isAuthor(req, p);
// The author's member id (older pitches only stored a name).
const authorIdOf = async (p) => p.authorId ?? (await adb.one("SELECT id FROM members WHERE name = ?", [p.author]))?.id ?? null;
const pitchLabel = (p) => `${p.direction[0].toUpperCase()}${p.direction.slice(1)} ${p.symbol}${p.title ? `: ${p.title}` : ""}`;

const FIELDS = ["symbol", "direction", "title", "thesis", "variantView", "killCriteria", "catalysts", "risks", "valuation", "bullCase", "baseCase", "bearCase", "bullPrice", "basePrice", "bearPrice", "sizePct", "confidencePct", "horizonMonths", "preMortem", "bearChecklist"];
const NUM = new Set(["bullPrice", "basePrice", "bearPrice", "sizePct", "confidencePct", "horizonMonths"]);

function clean(body) {
  const out = {};
  for (const f of FIELDS) {
    if (body[f] === undefined) continue;
    if (NUM.has(f)) {
      const v = body[f] === "" || body[f] === null ? null : Number(body[f]);
      if (v !== null && (!Number.isFinite(v) || v < 0)) throw Object.assign(new Error(`${f} must be a positive number.`), { status: 400 });
      if (f === "confidencePct" && v !== null && v > 100) throw Object.assign(new Error("Confidence must be 0-100."), { status: 400 });
      out[f] = v;
    } else out[f] = String(body[f]);
  }
  if (out.symbol !== undefined) {
    out.symbol = out.symbol.toUpperCase().trim();
    if (!/^[A-Z0-9.\-]{1,10}$/.test(out.symbol)) throw Object.assign(new Error("Enter a valid ticker."), { status: 400 });
  }
  if (out.direction !== undefined && !["buy", "add", "trim", "sell"].includes(out.direction)) {
    throw Object.assign(new Error("Direction must be buy, add, trim or sell."), { status: 400 });
  }
  return out;
}

async function tally(pitchId) {
  const votes = await adb.many(`
    SELECT v.vote, v.comment, v.createdAt, m.name, m.id AS memberId FROM votes v JOIN members m ON m.id = v.memberId
    WHERE v.pitchId = ? ORDER BY v.createdAt
  `, [pitchId]);
  const t = { yes: 0, no: 0, abstain: 0 };
  votes.forEach((v) => t[v.vote]++);
  const s = await getSettings();
  const decisive = t.yes + t.no;
  const yesPct = decisive ? (t.yes / decisive) * 100 : 0;
  const quorumMet = votes.length >= s.voteQuorum;
  return {
    votes,
    counts: t,
    total: votes.length,
    yesPct,
    quorum: s.voteQuorum,
    thresholdPct: s.voteThresholdPct,
    quorumMet,
    // Passing requires quorum AND strictly more than the threshold share of yes/no votes.
    passing: quorumMet && yesPct > s.voteThresholdPct,
  };
}

// Blind voting: while a vote is open, nobody sees the yes/no split or anyone's comment until
// they have voted themselves (so early votes don't anchor later ones). Closed pitches show all.
async function viewTally(pitchId, status, member) {
  const t = await tally(pitchId);
  const voted = !!member && t.votes.some((v) => v.memberId === member.id);
  if (status !== "voting" || voted) return { ...t, blind: false };
  return {
    votes: [], counts: null, total: t.total, yesPct: null, quorum: t.quorum, thresholdPct: t.thresholdPct,
    quorumMet: t.quorumMet, passing: null, blind: true,
  };
}

router.get("/pitches", optionalMember, async (req, res) => {
  const rows = await adb.many("SELECT * FROM pitches ORDER BY CASE status WHEN 'voting' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END, updatedAt DESC");
  const out = [];
  const myVotes = req.member ? new Set((await adb.many("SELECT pitchId FROM votes WHERE memberId = ?", [req.member.id])).map((v) => v.pitchId)) : new Set();
  for (const p of rows) {
    const t = await viewTally(p.id, p.status, req.member);
    out.push({ ...p, iVoted: myVotes.has(p.id), voteCounts: t.counts, voteTotal: t.total, passing: t.passing, blind: t.blind });
  }
  res.json(out);
});

// "Start a pitch from this": what we already know, with where each field came from. Optional ?from=dcf|whycheap|desk|ask,
// ?ref=<run id> (ask) and the DCF inputs (dcf, fcf, g, gT, r, shares, netCash) sent by the Valuation tab.
router.get("/pitches/prefill/:symbol", requireSignedIn, async (req, res) => {
  const symbol = String(req.params.symbol || "").toUpperCase();
  if (!/^[A-Z0-9.\-]{1,10}$/.test(symbol)) return res.status(400).json({ error: "Enter a valid ticker." });
  const q = req.query;
  const dcf = q.from === "dcf" ? { value: q.dcf, fcf: q.fcf, g: q.g, gT: q.gT, r: q.r, shares: q.shares, netCash: q.netCash } : null;
  res.json(await lifecycle.prefill(symbol, { from: q.from, ref: q.ref, dcf, member: req.member }));
});

// Pitches a buy or sell of this symbol can be linked to, newest first, and the one to pre-select (when exactly one fits).
router.get("/pitches/candidates/:symbol", requireSignedIn, async (req, res) => {
  const symbol = String(req.params.symbol || "").toUpperCase();
  if (!/^[A-Z0-9.\-]{1,10}$/.test(symbol)) return res.status(400).json({ error: "Enter a valid ticker." });
  res.json(await lifecycle.candidates(symbol, req.query.type === "sell" ? "sell" : "buy"));
});

// Pitches whose review date has passed or that have a tripped tripwire, with no review written yet.
router.get("/pitches/review-due", requireSignedIn, async (req, res) => res.json({ rows: await lifecycle.reviewDue() }));

router.get("/pitches/:id/outcome", requireSignedIn, async (req, res) => {
  const p = await adb.one("SELECT * FROM pitches WHERE id = ?", [req.params.id]);
  if (!p) return res.status(404).json({ error: "Pitch not found." });
  res.json(await lifecycle.outcome(p));
});

router.get("/pitches/:id/review-draft", requireSignedIn, async (req, res) => {
  const p = await adb.one("SELECT * FROM pitches WHERE id = ?", [req.params.id]);
  if (!p) return res.status(404).json({ error: "Pitch not found." });
  const entry = await adb.one("SELECT id FROM decision_journal WHERE kind = 'review' AND pitch_id = ?", [p.id]);
  res.json({ ...(await lifecycle.reviewDraft(p)), journalId: entry?.id ?? null });
});

// Writes the post-mortem into the decision journal, linked to the pitch.
router.post("/pitches/:id/review", requireSignedIn, async (req, res) => {
  const p = await adb.one("SELECT * FROM pitches WHERE id = ?", [req.params.id]);
  if (!p) return res.status(404).json({ error: "Pitch not found." });
  try { res.status(201).json(await lifecycle.writeReview(p, { note: req.body?.note, member: req.member })); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

router.get("/pitches/:id", optionalMember, async (req, res) => {
  const p = await adb.one("SELECT * FROM pitches WHERE id = ?", [req.params.id]);
  if (!p) return res.status(404).json({ error: "Pitch not found." });
  const prices = await latestPrices([p.symbol]);
  res.json({ ...p, readiness: readiness(p), review: pitchReview.review(p, prices[p.symbol]?.price ?? null, new Date().toISOString().slice(0, 10), await adb.many("SELECT * FROM tripwires WHERE pitchId = ?", [p.id])), tally: await viewTally(p.id, p.status, req.member), currentPrice: prices[p.symbol]?.price ?? null });
});

// What this trade would do to position, sector and cash weights and the policy limits.
router.get("/pitches/:id/fit", async (req, res) => {
  const p = await adb.one("SELECT * FROM pitches WHERE id = ?", [req.params.id]);
  if (!p) return res.status(404).json({ error: "Pitch not found." });
  try {
    const alloc = await portfolio.allocation();
    const sector = await yahoo.getSector(p.symbol).then((x) => x.sector || "").catch(() => "");
    res.json(fitCheck(alloc, p, sector));
  } catch (e) { res.status(502).json({ error: "Couldn't load the fund's weights right now." }); }
});

router.post("/pitches", requireSignedIn, idempotent(), async (req, res) => {
  let data;
  try { data = clean(req.body || {}); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  if (!data.symbol) return res.status(400).json({ error: "A ticker is required." });
  const prices = await latestPrices([data.symbol]);
  const row = { direction: "buy", title: "", thesis: "", variantView: "", killCriteria: "", catalysts: "", risks: "", valuation: "", bullCase: "", baseCase: "", bearCase: "", bullPrice: null, basePrice: null, bearPrice: null, sizePct: null, confidencePct: null, horizonMonths: null, preMortem: "", bearChecklist: "[]", ...data };
  const created = await adb.one(`
    INSERT INTO pitches (symbol, direction, title, author, authorId, thesis, variantView, killCriteria, catalysts, risks, valuation, bullCase, baseCase, bearCase, bullPrice, basePrice, bearPrice, sizePct, confidencePct, horizonMonths, preMortem, bearChecklist, priceAtPitch)
    VALUES (@symbol, @direction, @title, @author, @authorId, @thesis, @variantView, @killCriteria, @catalysts, @risks, @valuation, @bullCase, @baseCase, @bearCase, @bullPrice, @basePrice, @bearPrice, @sizePct, @confidencePct, @horizonMonths, @preMortem, @bearChecklist, @priceAtPitch)
    RETURNING *
  `, { ...row, author: req.member.name, authorId: req.member.id, priceAtPitch: prices[data.symbol]?.price ?? null });
  res.status(201).json(created);
});

router.put("/pitches/:id", requireSignedIn, async (req, res) => {
  const p = await adb.one("SELECT * FROM pitches WHERE id = ?", [req.params.id]);
  if (!p) return res.status(404).json({ error: "Pitch not found." });
  if (!isAuthorOrAdmin(req, p)) return res.status(403).json({ error: "Only the pitch's author or an admin can edit it." });
  if (!["draft", "voting"].includes(p.status)) return res.status(409).json({ error: "Decided pitches can't be edited." });
  let data;
  try { data = clean(req.body || {}); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  const merged = { ...p, ...data };
  await adb.run(`
    UPDATE pitches SET symbol=@symbol, direction=@direction, title=@title, thesis=@thesis, variantView=@variantView, killCriteria=@killCriteria, catalysts=@catalysts, risks=@risks,
      valuation=@valuation, bullCase=@bullCase, baseCase=@baseCase, bearCase=@bearCase, bullPrice=@bullPrice, basePrice=@basePrice,
      bearPrice=@bearPrice, sizePct=@sizePct, confidencePct=@confidencePct, horizonMonths=@horizonMonths, preMortem=@preMortem,
      bearChecklist=@bearChecklist, updatedAt=@now WHERE id=@id
  `, { ...merged, now: sqlNow() });
  res.json(await adb.one("SELECT * FROM pitches WHERE id = ?", [p.id]));
});

// Lifecycle: draft -> voting -> (approved | rejected) -> executed; draft/voting -> withdrawn.
router.post("/pitches/:id/status", requireSignedIn, async (req, res) => {
  const p = await adb.one("SELECT * FROM pitches WHERE id = ?", [req.params.id]);
  if (!p) return res.status(404).json({ error: "Pitch not found." });
  const action = req.body?.action;
  const allowed = action === "close" ? req.member.isAdmin || req.member.canTrade
    : action === "executed" ? req.member.canTrade
    : isAuthorOrAdmin(req, p);
  if (!allowed) {
    const who = action === "close" ? "a portfolio manager or admin" : action === "executed" ? "a portfolio manager" : "the pitch's author or an admin";
    return res.status(403).json({ error: `Only ${who} can do that.` });
  }
  const now = sqlNow();
  let status;
  if (action === "open" && p.status === "draft") {
    const r = readiness(p);
    if (!r.ready) return res.status(400).json({ error: `Before the vote can open, add: ${r.missing.join("; ")}.`, missing: r.missing });
    status = "voting";
    await adb.run("UPDATE pitches SET status='voting', votingOpenedAt=?, updatedAt=? WHERE id=?", [now, now, p.id]);
  } else if (action === "close" && p.status === "voting") {
    const t = await tally(p.id);
    if (!t.quorumMet) return res.status(400).json({ error: `Quorum not met: ${t.total} of ${t.quorum} required votes cast.` });
    status = t.passing ? "approved" : "rejected";
    const note = String(req.body?.note || "").trim().slice(0, 1000);
    await adb.run("UPDATE pitches SET status=?, decisionNote=?, decidedAt=?, updatedAt=? WHERE id=?", [status, note, now, now, p.id]);
    if (status === "approved") await lifecycle.seedFollowThrough(await adb.one("SELECT * FROM pitches WHERE id = ?", [p.id]));
  } else if (action === "executed" && p.status === "approved") {
    status = "executed";
    await adb.run("UPDATE pitches SET status='executed', updatedAt=? WHERE id=?", [now, p.id]);
    await lifecycle.seedFollowThrough(await adb.one("SELECT * FROM pitches WHERE id = ?", [p.id]));
  } else if (action === "withdraw" && ["draft", "voting"].includes(p.status)) {
    status = "withdrawn";
    await adb.run("UPDATE pitches SET status='withdrawn', decidedAt=?, updatedAt=? WHERE id=?", [now, now, p.id]);
  } else if (action === "reopen" && ["voting", "withdrawn"].includes(p.status)) {
    status = "draft";
    await adb.run("UPDATE pitches SET status='draft', decidedAt=NULL, updatedAt=? WHERE id=?", [now, p.id]);
  } else {
    return res.status(409).json({ error: `Can't ${action} a pitch that is ${p.status}.` });
  }
  const link = `#/pitches/${p.id}`;
  const fresh = await adb.one("SELECT * FROM pitches WHERE id = ?", [p.id]);
  if (status === "voting") require("../lib/feed/activity").pitchOpened(fresh, req.member);
  else if (["approved", "rejected", "executed"].includes(status)) require("../lib/feed/activity").pitchDecided(fresh, status, req.member, status === "executed" ? null : (await tally(p.id)).counts);
  try { require("../lib/platform/bus").emit("pitch_status", { pitchId: p.id, symbol: p.symbol, status, from: p.status }); } catch { /* agent triggers are optional */ }
  if (status === "voting") {
    // Research agents: the red team reads the pitch when it opens for a vote.
    const agents = require("../lib/agents");
    await agents.recordEvent({ dedupeKey: `pitch:${p.id}:voting:${new Date().toISOString().slice(0, 16)}`, symbol: p.symbol, type: "PITCH_SUBMITTED", title: `Pitch #${p.id} ${p.symbol} opened for a vote`, payload: { pitchId: p.id } });
    agents.kick();
    await notify("all", { type: "pitchVoting", title: `Vote open: ${pitchLabel(p)}`, body: `Pitched by ${p.author}.`, link }, { except: await authorIdOf(p) });
  } else if (["approved", "rejected", "executed"].includes(status)) {
    const voters = (await adb.many("SELECT memberId FROM votes WHERE pitchId = ?", [p.id])).map((v) => v.memberId);
    const what = status === "executed" ? "was carried out in the real fund" : `was ${status}`;
    await notify([await authorIdOf(p), ...voters].filter((id) => id != null), { type: "pitchResult", title: `${pitchLabel(p)} ${what}`, body: status === "executed" ? "" : `${(await tally(p.id)).counts.yes} yes, ${(await tally(p.id)).counts.no} no.${action === "close" && req.body?.note ? ` ${String(req.body.note).trim().slice(0, 200)}` : ""}`, link }, { except: req.member.id });
  }
  res.json({ ...await adb.one("SELECT * FROM pitches WHERE id = ?", [p.id]), tally: await viewTally(p.id, status, req.member) });
});

router.post("/pitches/:id/vote", requireSignedIn, idempotent(), async (req, res) => {
  const p = await adb.one("SELECT * FROM pitches WHERE id = ?", [req.params.id]);
  if (!p) return res.status(404).json({ error: "Pitch not found." });
  if (p.status !== "voting") return res.status(409).json({ error: "Voting isn't open on this pitch." });
  const { vote, comment = "" } = req.body || {};
  if (!["yes", "no", "abstain"].includes(vote)) return res.status(400).json({ error: "Vote must be yes, no or abstain." });
  if (vote === "no" && String(comment).trim().length < 5) return res.status(400).json({ error: "Say why you're voting no, in a few words, so the author can answer it." });
  await adb.run(`
    INSERT INTO votes (pitchId, memberId, vote, comment) VALUES (?, ?, ?, ?)
    ON CONFLICT(pitchId, memberId) DO UPDATE SET vote = excluded.vote, comment = excluded.comment, createdAt = ?
  `, [p.id, req.member.id, vote, String(comment).slice(0, 1000), sqlNow()]);
  res.json(await viewTally(p.id, p.status, req.member));
});

router.delete("/pitches/:id", requireSignedIn, async (req, res) => {
  const p = await adb.one("SELECT * FROM pitches WHERE id = ?", [req.params.id]);
  if (!p) return res.status(404).json({ error: "Pitch not found." });
  if (!isAuthorOrAdmin(req, p)) return res.status(403).json({ error: "Only the pitch's author or an admin can delete it." });
  if (p.status !== "draft") return res.status(409).json({ error: "Only drafts can be deleted; withdraw it instead." });
  await adb.run("DELETE FROM pitches WHERE id = ?", [p.id]);
  res.status(204).end();
});

module.exports = router;
