// GET /api/needs-you: what is waiting on the signed-in member (approvals, votes, chat mentions, personal notifications).
// The fund-wide alerts that need action come from /api/alerts; the client adds the two (public/needsYou.js).
const express = require("express");
const { requireSignedIn } = require("../middleware/auth");
const needsYou = require("../lib/needsYou");

const router = express.Router();
router.get("/needs-you", requireSignedIn, async (req, res) => {
  try { res.json(await needsYou.forMember(req.member)); }
  catch (err) { console.error("[needs-you]", err.message); res.status(500).json({ error: "Couldn't load what needs you right now." }); }
});

module.exports = router;
module.exports.autoMount = true;
