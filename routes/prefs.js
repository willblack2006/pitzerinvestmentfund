const express = require("express");
const { requireSignedIn } = require("../middleware/auth");
const { getPrefs, setPrefs } = require("../lib/prefs");

const router = express.Router();

router.get("/prefs", requireSignedIn, async (req, res) => res.json(await getPrefs(req.member.id)));

// Merge: only the keys sent change; null clears a key back to the default.
router.put("/prefs", requireSignedIn, async (req, res) => {
  try {
    res.json(await setPrefs(req.member.id, req.body || {}));
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

module.exports = router;
