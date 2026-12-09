// Admin diagnostics bundle: one downloadable JSON with what's needed to debug the data without
// shell access (holdings rows, settings, the computed allocation / cockpit / performance
// payloads, table counts, a peek at the Finviz export, 13F unit sanity). Admins only; each part
// has its own try/catch and ~8s timeout so one slow source can't sink the rest. Auto-mounted.
const express = require("express");
const { requireAdmin, INTERNAL_TOKEN } = require("../middleware/auth");
const adb = require("../lib/db");

const router = express.Router();
const PART_TIMEOUT_MS = 8000;
const SECRETISH = /key|token|secret|password|pass|auth|credential|salt|hash/i;

const withTimeout = (p, ms = PART_TIMEOUT_MS) => Promise.race([
  Promise.resolve(p),
  new Promise((_, rej) => setTimeout(() => rej(new Error(`timed out after ${ms / 1000}s`)), ms).unref?.()),
]);
async function part(fn) {
  try { return { ok: true, data: await withTimeout(fn()) }; } catch (e) { return { ok: false, error: String(e.message || e) }; }
}

function scrub(v) {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k]) => !SECRETISH.test(k)).map(([k, x]) => [k, scrub(x)]));
  return v;
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };

async function thirteenFUnits() {
  const rows = await adb.many("SELECT cik, period, shares, value FROM thirteenf_positions WHERE shares > 0");
  const by = new Map();
  for (const r of rows) {
    const k = `${r.cik}|${r.period}`;
    const g = by.get(k) || { cik: r.cik, period: r.period, prices: [], rows: 0, under1: 0, over5000: 0 };
    const px = Number(r.value) / Number(r.shares);
    g.prices.push(px); g.rows++;
    if (px < 1) g.under1++;
    if (px > 5000) g.over5000++;
    by.set(k, g);
  }
  const filings = [...by.values()].map(({ prices, ...g }) => ({ ...g, medianImpliedPrice: median(prices) }))
    .sort((a, b) => (b.under1 + b.over5000) - (a.under1 + a.over5000)).slice(0, 200);
  return { filingCount: by.size, rowCount: rows.length, impliedPriceUnder1: filings.reduce((n, f) => n + f.under1, 0), impliedPriceOver5000: filings.reduce((n, f) => n + f.over5000, 0), filings };
}

router.get("/admin/diagnostics", requireAdmin, async (req, res) => {
  const base = `http://127.0.0.1:${req.socket.localPort}`;
  const internal = async (path) => {
    const r = await fetch(base + path, { headers: { "x-pif-app": "1", "x-pif-internal": INTERNAL_TOKEN }, signal: AbortSignal.timeout(PART_TIMEOUT_MS) });
    const body = await r.json().catch(() => null);
    if (!r.ok) throw new Error(body?.error || `HTTP ${r.status}`);
    return body;
  };
  const finviz = require("../lib/data/finviz");
  const out = {
    generatedAt: new Date().toISOString(),
    positions: await part(() => adb.many("SELECT * FROM positions ORDER BY symbol")),
    settings: await part(async () => scrub(Object.fromEntries((await adb.many("SELECT key, value FROM settings")).filter((r) => !SECRETISH.test(r.key)).map((r) => [r.key, r.value])))),
    allocation: await part(() => internal("/api/portfolio/allocation")),
    cockpit: await part(() => internal("/api/cockpit")),
    performance: await part(() => internal("/api/portfolio/performance")),
    counts: await part(async () => ({
      transactions: Number((await adb.one("SELECT COUNT(*) AS n FROM transactions")).n),
      nav_history: Number((await adb.one("SELECT COUNT(*) AS n FROM nav_history")).n),
    })),
    finvizExport: await part(async () => {
      if (!finviz.token()) return { skipped: "FINVIZ_API_TOKEN is not set" };
      const csv = await finviz.fetchText({ v: "152", o: "-marketcap" });
      const rows = finviz.parseCsv(csv);
      return { header: rows[0] || [], firstRows: rows.slice(1, 4) };
    }),
    thirteenFUnits: await part(thirteenFUnits),
  };
  res.set({
    "Content-Type": "application/json; charset=utf-8",
    "Content-Disposition": `attachment; filename="pif-diagnostics-${new Date().toISOString().slice(0, 10)}.json"`,
    "Cache-Control": "no-store",
  });
  res.send(JSON.stringify(out, null, 2));
});

module.exports = router;
module.exports.autoMount = true;
