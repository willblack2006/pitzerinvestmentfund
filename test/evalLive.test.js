process.env.FINVIZ_MIN_INTERVAL_MS = process.env.FINVIZ_MIN_INTERVAL_MS || "5"; // tests: do not wait the real 5 s between Finviz calls
// Live checks (lib/evalLive.js): scoring, the free contract checks with stubbed sources, the run/report cycle,
// the GitHub issue post, and the admin-only routes. No network and no model.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pif-evallive-"));
process.env.DB_PATH = path.join(dir, "evallive.db");
process.env.EVAL_REPORT_DIR = path.join(dir, "eval");
const ev = require("../lib/evalLive");
const { startServer } = require("./helpers");

const goodWhyCheap = () => ({
  verdict: "likely_value_trap", headline: "Debt is doing the work.",
  checks: require("../lib/agents/workflows/whyCheap").CHECKS.map(([key]) => ({ key, finding: "Something.", leans: "neutral" })),
  unbacked: [],
});

test("why-cheap scoring: well-formed passes; skipped checks, missing data and unbacked numbers are named", () => {
  assert.equal(ev.scoreWhyCheap({ symbol: "X" }, goodWhyCheap()).pass, true);
  const bad = goodWhyCheap();
  bad.verdict = "buy";
  bad.checks[0].finding = "Not covered.";
  for (const c of bad.checks.slice(1, 6)) c.leans = "no_data";
  bad.unbacked = ["12.3", "45%"];
  const r = ev.scoreWhyCheap({ symbol: "X" }, bad);
  assert.equal(r.pass, false);
  assert.equal(r.problems.length, 4, r.problems.join("\n"));
  assert.match(r.problems.join(" "), /verdict "buy"/);
  assert.match(r.problems.join(" "), /skipped: valuation/);
  assert.match(r.problems.join(" "), /5\/8 checks had no data/);
  assert.match(r.problems.join(" "), /2 numbers not found/);
  assert.equal(ev.scoreWhyCheap({ symbol: "X", notVerdict: "likely_value_trap" }, goodWhyCheap()).pass, false);
});

test("finviz check: skip without a token, fail on a broken export, low finding for unread columns", async () => {
  assert.equal((await ev.checkFinviz({ finviz: { token: () => null } })).status, "skip");
  const probe = async () => ({ screen: { ok: true, rows: 50, headers: ["Ticker"], unmapped: ["New Col"] }, insider: { ok: false, headers: ["Foo"], error: "no Ticker column" } });
  const r = await ev.checkFinviz({ finviz: { token: () => "t", probe } });
  assert.equal(r.status, "fail");
  assert.deepEqual(r.findings.map((f) => f.severity).sort(), ["high", "low"]);
  const ok = await ev.checkFinviz({ finviz: { token: () => "t", probe: async () => ({ screen: { ok: true, rows: 1, headers: [], unmapped: ["X"] } }) } });
  assert.equal(ok.status, "pass", "unread columns alone are a low finding, not a failure");
});

test("finra check: passes on the expected fields, names renamed fields", async () => {
  const sv = Object.fromEntries(Array.from({ length: 1200 }, (_, i) => [`S${i}`, { shortVolume: 1, totalVolume: 2 }]));
  sv.AAPL = { shortVolume: 10, totalVolume: 30 };
  const finra = { fetchDay: async () => sv };
  const otcOk = {
    ...require("../lib/collectors/finraOtc"),
    queryAll: async (ds) => ds === "weeklySummary"
      ? [{ issueSymbolIdentifier: "AAPL", weekStartDate: "2026-11-02", summaryTypeCode: "ATS_W_SMBL", totalWeeklyShareQuantity: 5, totalWeeklyTradeCount: 1 }]
      : [{ symbolCode: "AAPL", settlementDate: "2026-11-14", currentShortPositionQuantity: 9, averageDailyVolumeQuantity: 3, daysToCoverQuantity: 3 }],
  };
  const now = new Date("2026-12-14T12:00:00Z");
  const r = await ev.checkFinra({ finra, otc: otcOk, now });
  assert.equal(r.status, "pass", JSON.stringify(r.findings));
  const renamed = { ...otcOk, queryAll: async (ds) => ds === "weeklySummary" ? [{ symbol: "AAPL", weekStart: "2026-11-02" }] : otcOk.queryAll(ds) };
  const r2 = await ev.checkFinra({ finra, otc: renamed, now });
  assert.equal(r2.status, "fail");
  assert.match(r2.findings[0].title, /weeklySummary field names changed/);
  assert.match(r2.findings[0].detail, /issueSymbolIdentifier/);
  const r3 = await ev.checkFinra({ finra: { fetchDay: async () => { throw new Error("404"); } }, otc: otcOk, now });
  assert.match(r3.findings[0].title, /No FINRA short-volume file/);
});

test("screener golden check counts misses and stops at the spend cap", async () => {
  const prev = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "test";
  try {
    const golden = [{ q: "a", fields: ["pe"] }, { q: "b", fields: ["roe"] }, { q: "c", fields: ["pe"] }];
    const nl = { _reset() {}, translate: async ({ text }, { complete }) => { await complete({}); return { isScreen: true, filters: text === "b" ? [{ field: "pe" }] : [{ field: "pe" }], unmapped: [] }; } };
    const budget = ev.makeBudget(0.025);
    const r = await ev.checkScreenNl({ budget, nl, golden, complete: async () => ({ costUsd: 0.01 }) });
    assert.equal(r.cases.filter((c) => c.skipped).length, 0);
    assert.equal(r.findings.length, 1);
    assert.match(r.findings[0].title, /"b"/);
    assert.equal(r.status, "fail");
    const tight = await ev.checkScreenNl({ budget: ev.makeBudget(0.015), nl, golden, complete: async () => ({ costUsd: 0.01 }) });
    assert.equal(tight.cases.filter((c) => c.skipped).length, 1);
  } finally { if (prev === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prev; }
});

test("run writes a report; list, get and markdown read it back; issue post only with findings and a token", async () => {
  const report = await ev.run({ only: ["finviz", "finra"], deps: {
    finviz: { finviz: { token: () => "t", probe: async () => ({ screen: { ok: false, headers: [], error: "HTTP 401" } }) } },
    finra: { finra: { fetchDay: async () => { throw new Error("x"); } }, otc: { queryAll: async () => [], atsRows: () => [], shortInterestRows: () => [] } },
  } });
  assert.deepEqual(report.checks.map((c) => c.key), ["finviz", "finra"]);
  assert.equal(report.counts.failing, 2);
  assert.equal(ev.list()[0].id, report.id);
  assert.equal(ev.get("latest").id, report.id);
  const md = ev.markdown(report);
  assert.match(md, /\*\*\[high\] Finviz screen export fails to parse\*\*/);
  assert.ok(md.indexOf("[high]") < md.indexOf("[medium]"), "high findings first");

  assert.match((await ev.postIssue(report, { env: {} })).skipped, /not set/);
  let sent = null;
  const fetchImpl = async (url, opts) => { sent = { url, body: JSON.parse(opts.body), auth: opts.headers.Authorization }; return new Response(JSON.stringify({ html_url: "https://github.com/o/r/issues/7", number: 7 }), { status: 201 }); };
  const posted = await ev.postIssue(report, { fetchImpl, env: { EVAL_GITHUB_TOKEN: "tok", EVAL_GITHUB_REPO: "o/r" } });
  assert.equal(posted.number, 7);
  assert.equal(sent.url, "https://api.github.com/repos/o/r/issues");
  assert.deepEqual(sent.body.labels, ["eval-finding"]);
  assert.equal(sent.auth, "Bearer tok");
  const clean = { ...report, checks: report.checks.map((c) => ({ ...c, findings: c.findings.map((f) => ({ ...f, isNew: false })) })) };
  assert.match((await ev.postIssue(clean, { fetchImpl, env: { EVAL_GITHUB_TOKEN: "tok", EVAL_GITHUB_REPO: "o/r" } })).skipped, /no new/);
  assert.ok(sent.body.body.length < 2500, "issue body stays small");
  assert.equal(sent.body.title.includes("new finding"), true);
});

test("a repeated finding is not new the second week; numbers in the title do not change its identity", async () => {
  const dep = { finviz: { finviz: { token: () => "t", probe: async () => ({ quote: { ok: false, headers: [], error: "HTTP 500" } }) } } };
  const r1 = await ev.run({ only: ["finviz"], deps: dep });
  const r2 = await ev.run({ only: ["finviz"], deps: dep });
  assert.equal(r1.counts.new, 1);
  assert.equal(r2.counts.new, 0);
  assert.equal(r2.checks[0].findings[0].fp, r1.checks[0].findings[0].fp);
  assert.equal(ev.fingerprint("a", { title: "Missing 12 fields" }), ev.fingerprint("a", { title: "Missing 99 fields" }));
});

test("weekly schedule registers only with EVALS_WEEKLY=1", () => {
  const names = [];
  const jobs = { register: (n) => names.push(n) };
  delete process.env.EVALS_WEEKLY;
  assert.equal(ev.schedule({ jobs }), false);
  process.env.EVALS_WEEKLY = "1";
  try { assert.equal(ev.schedule({ jobs }), true); } finally { delete process.env.EVALS_WEEKLY; }
  assert.deepEqual(names, ["evals:weekly"]);
});

test("live check routes are admin-only; a run with no keys skips the model checks", { timeout: 60000 }, async () => {
  const s = await startServer({ env: { EVAL_REPORT_DIR: path.join(dir, "srv-eval"), OPENAI_API_KEY: "", FINVIZ_API_TOKEN: "" } });
  try {
    const m = await s.createMember("Evan");
    assert.equal((await s.api("/api/admin/evals", { member: m.cookie })).status, 403);
    assert.equal((await s.api("/api/admin/evals/run", { method: "POST", member: m.cookie, body: {} })).status, 403);
    const before = await s.api("/api/admin/evals", { auth: true });
    assert.equal(before.status, 200);
    assert.equal(before.body.aiConfigured, false);
    assert.deepEqual(before.body.reports, []);
    const start = await s.api("/api/admin/evals/run", { method: "POST", auth: true, body: { only: ["screen_nl", "why_cheap", "agents", "nope"] } });
    assert.equal(start.status, 202);
    let list;
    for (let i = 0; i < 50; i++) { list = await s.api("/api/admin/evals", { auth: true }); if (!list.body.running && list.body.reports.length) break; await new Promise((r) => setTimeout(r, 100)); }
    const rep = list.body.reports[0];
    assert.deepEqual(rep.checks.map((c) => [c.key, c.status]), [["screen_nl", "skip"], ["why_cheap", "skip"], ["agents", "skip"]]);
    const md = await s.api(`/api/admin/evals/${rep.id}.md`, { auth: true });
    assert.equal(md.status, 200);
    assert.match(md.text, /# PIF live checks/);
    assert.equal((await s.api(`/api/admin/evals/${rep.id}`, { auth: true })).body.id, rep.id);
    assert.equal((await s.api("/api/admin/evals/nope", { auth: true })).status, 404);
  } finally { await s.stop(); }
});
