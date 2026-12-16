// Saved screener views, shared across the club. Auto-mounted under /api.
//   GET    /api/data/screen-views        every saved view with its author
//   POST   /api/data/screen-views        { name, filters }
//   DELETE /api/data/screen-views/:id    the author or an admin
const express = require("express");
const { requireSignedIn } = require("../middleware/auth");
const adb = require("../lib/db");

const router = express.Router();
const LEGACY = ["marketCap", "sector", "peMax", "dividendYieldMin", "avgVolumeMin", "priceMin", "exchange"];
// A view is the screener's query: { f: ["pe:max:20", ...], sort, cols, universe }. Views saved before filter chips hold the
// original keys ({ marketCap, sector, ... }); both are kept as sent, trimmed, and the screener reads either.
const clean = (f) => {
  if (!f || typeof f !== "object") return {};
  const out = Object.fromEntries(LEGACY.filter((k) => f[k] != null && f[k] !== "").map((k) => [k, String(f[k]).slice(0, 40)]));
  const list = [].concat(f.f || []).map((x) => String(x).slice(0, 400)).filter((x) => /^[a-zA-Z0-9]+:[a-zA-Z]+:/.test(x)).slice(0, 30);
  if (list.length) out.f = list;
  if (out.f || Object.keys(out).length) {
    if (f.sort) out.sort = String(f.sort).slice(0, 40);
    if (f.cols) out.cols = String(f.cols).slice(0, 20);
    if (f.universe === "all") out.universe = "all";   // include ETFs and funds
  }
  return out;
};
const bad = (res, msg) => res.status(400).json({ error: msg });

router.get("/data/screen-views", requireSignedIn, async (req, res) => {
  const rows = await adb.many("SELECT v.id, v.name, v.filters, v.created_at AS createdAt, v.owner_id AS ownerId, m.name AS author FROM screen_views v LEFT JOIN members m ON m.id = v.owner_id ORDER BY v.name");
  res.json({ views: rows.map((r) => ({ ...r, filters: JSON.parse(r.filters || "{}"), mine: r.ownerId === req.member.id })) });
});

router.post("/data/screen-views", requireSignedIn, async (req, res) => {
  const name = String(req.body?.name || "").trim().slice(0, 60);
  if (!name) return bad(res, "Give the view a name.");
  const filters = clean(req.body?.filters);
  if (!Object.keys(filters).length) return bad(res, "Set at least one filter before saving.");
  if ((await adb.one("SELECT COUNT(*) AS n FROM screen_views WHERE owner_id = ?", [req.member.id])).n >= 50) return bad(res, "You have 50 saved views already; delete one first.");
  const row = await adb.one("INSERT INTO screen_views (owner_id, name, filters) VALUES (?, ?, ?) RETURNING id", [req.member.id, name, JSON.stringify(filters)]);
  res.status(201).json({ id: row.id, name, filters });
});

router.delete("/data/screen-views/:id", requireSignedIn, async (req, res) => {
  const v = await adb.one("SELECT owner_id FROM screen_views WHERE id = ?", [Number(req.params.id) | 0]);
  if (!v) return res.status(404).json({ error: "No such view." });
  if (v.owner_id !== req.member.id && !req.member.isAdmin) return res.status(403).json({ error: "Only the author or an admin can delete a view." });
  const id = Number(req.params.id) | 0;
  for (const t of ["screen_watch", "screen_view_members", "screen_view_events", "screen_view_state"]) await adb.run(`DELETE FROM ${t} WHERE view_id = ?`, [id]);
  await adb.run("DELETE FROM screen_views WHERE id = ?", [id]);
  res.json({ ok: true });
});

router.autoMount = true;
module.exports = router;
