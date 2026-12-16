process.env.FINVIZ_MIN_INTERVAL_MS = process.env.FINVIZ_MIN_INTERVAL_MS || "5"; // tests: do not wait the real 5 s between Finviz calls
// Deny by default: a signed-out request to anything under /api (except the sign-in flow) is a 401.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startServer } = require("./helpers");
const { normSymbol } = require("../lib/symbol");
const { PUBLIC_API } = require("../middleware/auth");

const routesDir = path.join(__dirname, "..", "routes");
const SUBST = { symbol: "AAPL", id: "1", token: "a".repeat(43), name: "x", slug: "x", key: "x", kind: "x", period: "2025Q4", date: "2026-01-01" };
function getPaths() {
  const out = new Set();
  for (const f of fs.readdirSync(routesDir).filter((n) => n.endsWith(".js"))) {
    const src = fs.readFileSync(path.join(routesDir, f), "utf8");
    for (const m of src.matchAll(/router\.get\(\s*["'`]([^"'`]+)["'`]/g)) {
      out.add("/api" + m[1].replace(/:(\w+)\??/g, (_, n) => SUBST[n] || "1").replace(/\/\*.*$/, ""));
    }
  }
  return [...out].sort();
}
const isPublic = (p) => PUBLIC_API.some((r) => r.method === "GET" && r.re.test(p.replace(/^\/api/, "")));

test("every non-allowlisted GET route under /api is 401 when signed out", async () => {
  const s = await startServer();
  try {
    const paths = getPaths();
    assert.ok(paths.length > 100, `expected many routes, found ${paths.length}`);
    const leaks = [];
    for (const p of paths) {
      if (isPublic(p)) continue;
      const r = await s.api(p);
      if (r.status !== 401 || r.body?.code !== "signin") leaks.push(`${p} -> ${r.status}`);
    }
    assert.deepEqual(leaks, []);
  } finally { await s.stop(); }
});

test("sign-in flow stays reachable signed out; an unknown /api path is also 401", async () => {
  const s = await startServer();
  try {
    assert.equal((await s.api("/api/auth/session")).status, 200);
    assert.notEqual((await s.api("/api/auth/invite/nope")).body?.code, "signin");
    assert.equal((await s.api("/api/no-such-thing")).status, 401);
  } finally { await s.stop(); }
});

test("/api/events gives visitors 401 and members a stream", async () => {
  const s = await startServer();
  try {
    assert.equal((await s.api("/api/events")).status, 401);
    const cookie = await s.ensureAdmin();
    const ac = new AbortController();
    const res = await fetch(s.base + "/api/events", { headers: { Cookie: cookie }, signal: ac.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/event-stream/);
    ac.abort();
  } finally { await s.stop(); }
});

test("normSymbol uppercases, trims and maps class suffixes; rejects junk", () => {
  assert.equal(normSymbol(" aapl "), "AAPL");
  assert.equal(normSymbol("BRK.B"), "BRK-B");
  assert.equal(normSymbol("brk/b"), "BRK-B");
  assert.equal(normSymbol("BRK-B"), "BRK-B");
  assert.equal(normSymbol("^GSPC"), null); // must start alphanumeric
  assert.equal(normSymbol("EURUSD=X"), "EURUSD=X");
  for (const bad of ["", "   ", "A B", "<script>", "A".repeat(16), "../etc", null, undefined]) assert.equal(normSymbol(bad), null, String(bad));
});

test("a bad ticker in a :symbol route is a 400 bad_ticker (after sign-in)", async () => {
  const s = await startServer();
  try {
    const r = await s.api("/api/alt-events/%3Cscript%3E", { auth: true });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "bad_ticker");
    assert.equal((await s.api("/api/alt-events/BRK.B", { auth: true })).body.symbol, "BRK-B");
  } finally { await s.stop(); }
});

test("admin diagnostics: 401 signed out, 403 for a member, JSON download for an admin", async () => {
  const s = await startServer();
  try {
    assert.equal((await s.api("/api/admin/diagnostics")).status, 401);
    const m = await s.createMember("Plain");
    assert.equal((await s.api("/api/admin/diagnostics", { member: m.cookie })).status, 403);
    const cookie = await s.ensureAdmin();
    const res = await fetch(s.base + "/api/admin/diagnostics", { headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-disposition"), /attachment; filename="pif-diagnostics-\d{4}-\d{2}-\d{2}\.json"/);
    const body = await res.json();
    for (const k of ["positions", "settings", "allocation", "cockpit", "performance", "counts", "finvizExport", "thirteenFUnits"]) assert.ok(k in body, k);
    assert.equal(body.counts.ok, true);
    assert.equal(body.thirteenFUnits.ok, true);
    assert.doesNotMatch(JSON.stringify(body.settings), /token|secret|password/i);
  } finally { await s.stop(); }
});
