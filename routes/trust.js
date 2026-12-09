// FD-23: data trust badges. One signed-in endpoint listing every key number's source, as-of and freshness.
const express = require("express");
const { requireSignedIn } = require("../middleware/auth");
const trust = require("../lib/trust");

const router = express.Router();
let cache = { at: 0, body: null };

router.get("/trust", requireSignedIn, async (req, res) => {
  try {
    if (!cache.body || Date.now() - cache.at > 30000) {
      const items = await trust.gather();
      cache = { at: Date.now(), body: { items, summary: trust.summarize(items), generatedAt: new Date().toISOString() } };
    }
    res.json(cache.body);
  } catch (e) { console.error("[trust]", e); res.status(500).json({ error: "Couldn't check data freshness. Try again." }); }
});

module.exports = router;
module.exports.autoMount = true;
module.exports._reset = () => { cache = { at: 0, body: null }; };
