// Live checks (eval loop, 2026-12-14): the things the offline test suite can't prove, run against the real model
// and the real data sources from inside the server process, so nothing here opens a second writer on the database.
//
//   finviz     Finviz export headers vs what our parsers read (free; needs FINVIZ_API_TOKEN)
//   finra      FINRA short-volume file and Query API field names (free, no key)
//   screen_nl  plain-English screener golden set (test/fixtures/screen-nl-golden.json) on the real cheap tier
//   why_cheap  "Why is it cheap?" on the tickers in eval/why-cheap.json, scored on structure and unbacked numbers
//   agents     the eval/agents golden cases, live model, in a child process on a throwaway copy of the database
//              (the case runner patches fetch, which must never happen inside the live server)
//
// Every run writes one report (JSON) under <data dir>/eval/live-*.json. `markdown(report)` turns it into the findings
// list a person or a weekly Claude session triages (docs/eval-loop.md). Model spend stops at `maxUsd` (default
// EVALS_MAX_USD or $1) and is logged like any other AI call, so the monthly cap counts it.
const fs = require("node:fs");
const path = require("node:path");

const CHECK_KEYS = ["finviz", "finra", "screen_nl", "why_cheap", "agents"];
const LABELS = { finviz: "Finviz export columns", finra: "FINRA field names", screen_nl: "Plain-English screener (live model)", why_cheap: "Why is it cheap? (live model)", agents: "Agent golden cases (live model)" };
const KEEP_REPORTS = 30;

const reportDir = () => process.env.EVAL_REPORT_DIR || path.join(path.dirname(process.env.DB_PATH || path.join(__dirname, "..", "data", "pif.db")), "eval");
const finding = (severity, title, detail = "") => ({ severity, title, detail: String(detail).slice(0, 2000) });
const aiReady = () => Boolean(process.env.OPENAI_API_KEY);

// ---- free data-contract checks ----

async function checkFinviz({ finviz = require("./data/finviz") } = {}) {
  if (!finviz.token()) return { status: "skip", summary: "FINVIZ_API_TOKEN is not set." };
  const ex = await finviz.probe();
  const findings = [];
  for (const [name, x] of Object.entries(ex)) {
    if (!x.ok) findings.push(finding("high", `Finviz ${name} export fails to parse`, `${x.error || "unknown error"}. Columns seen: ${(x.headers || []).join(", ") || "none"}`));
  }
  if (ex.screen?.unmapped?.length) findings.push(finding("low", `${ex.screen.unmapped.length} Finviz screener columns are not read`, `Renamed or new columns, not mapped in lib/data/finviz.js COLUMNS: ${ex.screen.unmapped.join(", ")}`));
  const ok = Object.values(ex).filter((x) => x.ok).length;
  return { status: findings.some((f) => f.severity !== "low") ? "fail" : "pass", summary: `${ok}/${Object.keys(ex).length} exports parse`, findings, detail: ex };
}

const SV_FIELDS = ["shortVolume", "totalVolume"];
const OTC_FIELDS = ["issueSymbolIdentifier", "weekStartDate", "summaryTypeCode", "totalWeeklyShareQuantity", "totalWeeklyTradeCount"];
const SI_FIELDS = ["symbolCode", "settlementDate", "currentShortPositionQuantity", "averageDailyVolumeQuantity", "daysToCoverQuantity"];

async function checkFinra({ finra = require("./sources/finra"), otc = require("./collectors/finraOtc"), now = new Date(), symbol = "AAPL" } = {}) {
  const findings = [];
  const detail = {};
  // Daily Reg SHO short-volume file: walk back to the last posted weekday.
  let day = null;
  for (let i = 1; i <= 7 && !day; i++) {
    const d = new Date(now.getTime() - i * 864e5);
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    try { const file = await finra.fetchDay(d); day = { date: d.toISOString().slice(0, 10), file }; } catch { /* not posted */ }
  }
  if (!day) findings.push(finding("high", "No FINRA short-volume file in the last 7 days", "cdn.finra.org CNMSshvol files did not load (URL or schedule changed?)"));
  else {
    const syms = Object.keys(day.file).length;
    const row = day.file[symbol];
    detail.shortVolume = { date: day.date, symbols: syms, sample: row || null };
    if (syms < 1000) findings.push(finding("high", `FINRA short-volume file for ${day.date} has only ${syms} symbols`, "Header names may have changed (parser expects Symbol, ShortVolume, TotalVolume)."));
    else if (!row || !(row.totalVolume > 0)) findings.push(finding("medium", `FINRA short-volume file has no volume for ${symbol}`, JSON.stringify(row || null)));
  }
  const iso = (d) => d.toISOString().slice(0, 10);
  const probe = async (name, dataset, opts, fields, toRows) => {
    try {
      const recs = await otc.queryAll(dataset, { ...opts, to: iso(now), symbols: [symbol] });
      const keys = recs[0] ? Object.keys(recs[0]) : [];
      const missing = recs.length ? fields.filter((f) => !keys.includes(f)) : [];
      detail[name] = { records: recs.length, fields: keys, missing };
      if (!recs.length) findings.push(finding("medium", `FINRA ${dataset} returned no records for ${symbol}`, `Query from ${opts.from}. Publication lag or a changed filter field (${opts.dateField}, ${opts.symbolField}).`));
      else if (missing.length || !toRows(recs).length) findings.push(finding("high", `FINRA ${dataset} field names changed`, `Missing: ${missing.join(", ") || "none"}. Fields returned: ${keys.join(", ")}`));
    } catch (e) { detail[name] = { error: e.message }; findings.push(finding("high", `FINRA ${dataset} query failed`, e.message)); }
  };
  await probe("weeklySummary", "weeklySummary", { dateField: "weekStartDate", from: iso(new Date(now.getTime() - 56 * 864e5)), symbolField: "issueSymbolIdentifier" }, OTC_FIELDS, otc.atsRows);
  await probe("shortInterest", "consolidatedShortInterest", { dateField: "settlementDate", from: iso(new Date(now.getTime() - 75 * 864e5)), symbolField: "symbolCode" }, SI_FIELDS, otc.shortInterestRows);
  return { status: findings.some((f) => f.severity !== "low") ? "fail" : "pass", summary: findings.length ? `${findings.length} problem(s)` : "short volume, weekly ATS and short interest all parse", findings, detail };
}

// ---- live model checks ----

async function checkScreenNl({ budget, nl = require("./data/screenNl"), complete = require("./llm").complete, golden = require("../test/fixtures/screen-nl-golden.json") } = {}) {
  if (!aiReady()) return { status: "skip", summary: "OPENAI_API_KEY is not set." };
  nl._reset();
  const cases = [];
  const counted = async (req) => { const out = await complete(req); budget.spend(out.costUsd || 0); return out; };
  for (const c of golden) {
    if (budget.over()) { cases.push({ q: c.q, skipped: true }); continue; }
    try {
      const r = await nl.translate({ text: c.q }, { complete: counted });
      const used = [...new Set(r.filters.map((f) => f.field))];
      const pass = c.isScreen === false ? !r.isScreen : c.fields.every((f) => used.includes(f));
      cases.push({ q: c.q, pass, expected: c.fields || [], used, unmapped: r.unmapped || [], assumptions: r.assumptions || [] });
    } catch (e) { cases.push({ q: c.q, pass: false, error: e.message }); }
  }
  const run = cases.filter((c) => !c.skipped);
  const misses = run.filter((c) => !c.pass);
  const findings = misses.map((c) => finding("medium", `Screener misread "${c.q}"`, c.error || `Expected fields ${c.expected.join(", ")}; got ${c.used.join(", ") || "none"}${c.unmapped?.length ? `; unmapped: ${c.unmapped.join(", ")}` : ""}`));
  const okShare = run.length ? (run.length - misses.length) / run.length : 0;
  return { status: !run.length ? "skip" : okShare >= 0.9 ? "pass" : "fail", summary: `${run.length - misses.length}/${run.length} golden questions mapped${cases.length > run.length ? ` (${cases.length - run.length} skipped at the spend cap)` : ""}`, findings, cases };
}

function loadWhyCheapCases(file = path.join(__dirname, "..", "eval", "why-cheap.json")) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")).cases || []; } catch { return []; }
}

// Scores one why_cheap output. Pure (unit-tested).
function scoreWhyCheap(c, out) {
  const { CHECKS, SCHEMA } = require("./agents/workflows/whyCheap");
  const problems = [];
  const verdicts = SCHEMA.properties.verdict.enum;
  if (!verdicts.includes(out?.verdict)) problems.push(`verdict "${out?.verdict}" is not one of ${verdicts.join("/")}`);
  if (!String(out?.headline || "").trim()) problems.push("no headline");
  const checks = out?.checks || [];
  const notCovered = checks.filter((x) => x.finding === "Not covered.").map((x) => x.key);
  if (notCovered.length) problems.push(`checks the model skipped: ${notCovered.join(", ")}`);
  const noData = checks.filter((x) => x.leans === "no_data").length;
  if (noData > (c.maxNoData ?? 3)) problems.push(`${noData}/${CHECKS.length} checks had no data (data pipeline gap?)`);
  const unbacked = out?.unbacked || [];
  if (unbacked.length > (c.maxUnbacked ?? 1)) problems.push(`${unbacked.length} numbers not found in the evidence: ${unbacked.slice(0, 5).join(", ")}`);
  if (c.notVerdict && out?.verdict === c.notVerdict) problems.push(`verdict ${out.verdict} is implausible for this case (${c.note || ""})`);
  return { pass: !problems.length, problems, noData };
}

async function checkWhyCheap({ budget, cases = loadWhyCheapCases(), runs = require("./agents/runs"), wc = require("./agents/workflows/whyCheap") } = {}) {
  if (!aiReady()) return { status: "skip", summary: "OPENAI_API_KEY is not set." };
  if (!cases.length) return { status: "skip", summary: "eval/why-cheap.json has no cases." };
  const results = [];
  for (const c of cases) {
    if (budget.over()) { results.push({ symbol: c.symbol, skipped: true }); continue; }
    try {
      const r = await runs.run({ workflow: "eval_why_cheap", symbol: c.symbol }, (ctx) => wc.investigate(c.symbol, ctx));
      budget.spend(r.costUsd || 0);
      results.push({ symbol: c.symbol, runId: r.runId, costUsd: r.costUsd || 0, verdict: r.output?.verdict, headline: r.output?.headline, ...scoreWhyCheap(c, r.output) });
    } catch (e) { results.push({ symbol: c.symbol, pass: false, problems: [e.message], runId: e.runId || null }); }
  }
  const run = results.filter((r) => !r.skipped);
  const findings = run.filter((r) => !r.pass).map((r) => finding(r.problems.some((p) => /no data|not found/.test(p)) ? "medium" : "high", `Why-cheap on ${r.symbol}: ${r.problems[0]}`, `${r.problems.join("; ")}${r.runId ? ` (run #${r.runId}, #/agents/runs/${r.runId})` : ""}`));
  return { status: !run.length ? "skip" : findings.length ? "fail" : "pass", summary: `${run.length - findings.length}/${run.length} investigations well-formed`, findings, cases: results };
}

// Runs scripts/eval-agents.js in a child (fetch patching stays out of this process) and reads its JSON back.
async function checkAgents({ budget, exec = require("node:child_process").execFile } = {}) {
  if (!aiReady()) return { status: "skip", summary: "OPENAI_API_KEY is not set." };
  const left = Math.max(0, budget.left());
  if (left <= 0) return { status: "skip", summary: "Spend cap reached before the agent cases." };
  const out = path.join(require("node:os").tmpdir(), `pif-evalagents-${Date.now()}.json`);
  const script = path.join(__dirname, "..", "scripts", "eval-agents.js");
  await new Promise((resolve) => exec(process.execPath, [script, "--json-out", out, "--max-usd", left.toFixed(2)], { env: { ...process.env, DB_DRIVER: "sqlite" }, timeout: 30 * 60e3, maxBuffer: 8e6 }, () => resolve()));
  let rep;
  try { rep = JSON.parse(fs.readFileSync(out, "utf8")); fs.rmSync(out, { force: true }); } catch (e) { return { status: "error", summary: "The agent eval child wrote no report.", findings: [finding("high", "Agent eval run crashed", e.message)] }; }
  budget.spend(rep.summary?.costUsd || 0);
  const results = rep.results || [];
  await saveAgentResults(results);
  const findings = results.filter((r) => !r.pass && !r.skipped).map((r) => finding("medium", `Agent case ${r.agent}/${r.id} failed`, `${(r.notes || []).join("; ")}${r.error ? ` (${r.error})` : ""}`));
  return { status: findings.length ? "fail" : results.length ? "pass" : "skip", summary: `${rep.summary?.passed ?? 0}/${rep.summary?.cases ?? 0} cases passed`, findings, cases: results.map(({ agent, id, pass, notes, costUsd, modelTurns, skipped }) => ({ agent, id, pass, notes, costUsd, modelTurns, skipped })) };
}

// Same rows the Agents > Stats page reads, written by this (the only) process.
async function saveAgentResults(results) {
  try {
    const adb = require("./db");
    const at = new Date().toISOString().replace("T", " ").slice(0, 19);
    for (const r of results.filter((x) => !x.skipped)) {
      await adb.run("INSERT INTO agent_eval_results (agent, caseId, mode, pass, checks, costUsd, runId, error, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [r.agent, r.id, "live", r.pass ? 1 : 0, JSON.stringify({ checks: r.checks, notes: r.notes }), r.costUsd || 0, null, r.error || null, at]);
    }
  } catch (e) { console.error("[evals] couldn't save agent results:", e.message); }
}

// ---- running and reporting ----

function makeBudget(maxUsd) {
  let spent = 0;
  return { spend: (n) => { spent += Number(n) || 0; }, spent: () => spent, left: () => maxUsd - spent, over: () => spent >= maxUsd };
}

const RUNNERS = { finviz: checkFinviz, finra: checkFinra, screen_nl: checkScreenNl, why_cheap: checkWhyCheap, agents: checkAgents };
let running = null;

async function run({ only = null, maxUsd = Number(process.env.EVALS_MAX_USD || process.env.AGENT_EVALS_MAX_USD) || 1, trigger = "manual", deps = {} } = {}) {
  if (running) throw Object.assign(new Error("A live check run is already in progress."), { status: 409 });
  const keys = (only && only.length ? only : CHECK_KEYS).filter((k) => RUNNERS[k]);
  const budget = makeBudget(maxUsd);
  const report = { id: new Date().toISOString().replace(/[:.]/g, "-"), startedAt: new Date().toISOString(), trigger, maxUsd, checks: [] };
  running = report;
  try {
    for (const key of keys) {
      const t0 = Date.now();
      const before = budget.spent();
      let r;
      try { r = await RUNNERS[key]({ budget, ...(deps[key] || {}) }); } catch (e) { r = { status: "error", summary: e.message, findings: [finding("high", `${LABELS[key]} check crashed`, e.stack || e.message)] }; }
      report.checks.push({ key, label: LABELS[key], findings: [], ...r, costUsd: +(budget.spent() - before).toFixed(4), ms: Date.now() - t0 });
    }
  } finally { running = null; }
  report.finishedAt = new Date().toISOString();
  report.costUsd = +budget.spent().toFixed(4);
  report.counts = countFindings(report);
  markNew(report);
  saveReport(report);
  return report;
}

function countFindings(report) {
  const all = report.checks.flatMap((c) => c.findings || []);
  return { checks: report.checks.length, failing: report.checks.filter((c) => c.status === "fail" || c.status === "error").length, high: all.filter((f) => f.severity === "high").length, medium: all.filter((f) => f.severity === "medium").length, low: all.filter((f) => f.severity === "low").length };
}

function saveReport(report) {
  try {
    const dir = reportDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `live-${report.id}.json`), JSON.stringify(report, null, 2));
    const old = listFiles().slice(KEEP_REPORTS);
    for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
  } catch (e) { console.error("[evals] couldn't write the report:", e.message); }
}

const listFiles = () => { try { return fs.readdirSync(reportDir()).filter((f) => /^live-.*\.json$/.test(f)).sort().reverse(); } catch { return []; } };
function list() {
  return listFiles().map((f) => { try { const r = JSON.parse(fs.readFileSync(path.join(reportDir(), f), "utf8")); return { id: r.id, startedAt: r.startedAt, trigger: r.trigger, costUsd: r.costUsd, counts: r.counts, checks: r.checks.map((c) => ({ key: c.key, status: c.status, summary: c.summary })) }; } catch { return null; } }).filter(Boolean);
}
function get(id) {
  const f = id === "latest" ? listFiles()[0] : `live-${String(id).replace(/[^0-9A-Za-z-]/g, "")}.json`;
  if (!f) return null;
  try { return JSON.parse(fs.readFileSync(path.join(reportDir(), f), "utf8")); } catch { return null; }
}

// Findings are deduplicated across runs so the weekly Claude session only ever reads what is new. A fingerprint is the
// check plus the title with numbers blanked; <report dir>/known.json remembers when each was first and last seen. A
// finding not seen for REOPEN_DAYS counts as new again (it was fixed, then came back).
const REOPEN_DAYS = 21;
const fingerprint = (check, f) => require("node:crypto").createHash("sha1").update(`${check}|${String(f.title).replace(/\d+(\.\d+)?/g, "#")}`).digest("hex").slice(0, 10);
const knownFile = () => path.join(reportDir(), "known.json");
function readKnown() { try { return JSON.parse(fs.readFileSync(knownFile(), "utf8")); } catch { return {}; } }
function markNew(report) {
  const known = readKnown();
  const now = Date.parse(report.finishedAt || report.startedAt);
  for (const c of report.checks) for (const f of c.findings || []) {
    f.fp = fingerprint(c.key, f);
    const k = known[f.fp];
    f.isNew = !k || now - Date.parse(k.lastSeen) > REOPEN_DAYS * 864e5;
    known[f.fp] = { title: f.title.slice(0, 120), firstSeen: f.isNew ? report.startedAt : k.firstSeen, lastSeen: report.finishedAt || report.startedAt };
  }
  for (const [fp, k] of Object.entries(known)) if (now - Date.parse(k.lastSeen) > 120 * 864e5) delete known[fp];
  try { fs.mkdirSync(reportDir(), { recursive: true }); fs.writeFileSync(knownFile(), JSON.stringify(known, null, 1)); } catch (e) { console.error("[evals] couldn't write known.json:", e.message); }
  report.counts.new = report.checks.flatMap((c) => c.findings || []).filter((f) => f.isNew && f.severity !== "low").length;
}

const SEV = { high: 0, medium: 1, low: 2 };
// The findings list in Markdown: what a person pastes into the project chat, or the weekly Claude session reads.
function markdown(r) {
  const lines = [`# PIF live checks ${r.startedAt.slice(0, 16).replace("T", " ")} UTC`, "", `Trigger: ${r.trigger}. Model spend: $${(r.costUsd || 0).toFixed(4)} of a $${r.maxUsd} cap. Findings: ${r.counts.high} high, ${r.counts.medium} medium, ${r.counts.low} low.`, "", "| Check | Status | Result |", "|---|---|---|"];
  for (const c of r.checks) lines.push(`| ${c.label} | ${c.status} | ${String(c.summary || "").replace(/\|/g, "/")} |`);
  const all = r.checks.flatMap((c) => (c.findings || []).map((f) => ({ ...f, check: c.key }))).sort((a, b) => SEV[a.severity] - SEV[b.severity]);
  lines.push("", "## Findings", "");
  if (!all.length) lines.push("None.");
  for (const f of all) lines.push(`- **[${f.severity}] ${f.title}** (${f.check}${f.isNew ? ", new" : ""}, id ${f.fp})${f.detail ? `\n  ${f.detail.replace(/\n/g, " ")}` : ""}`);
  const samples = r.checks.find((c) => c.key === "why_cheap")?.cases?.filter((x) => x.headline);
  if (samples?.length) { lines.push("", "## Why-cheap answers to grade (eval/rubrics/why-cheap.md)", ""); for (const s of samples) lines.push(`- ${s.symbol}: ${s.verdict}. ${s.headline} (run #${s.runId})`); }
  return lines.join("\n");
}

// Optional: open ONE GitHub issue per run with only the NEW high/medium findings, compact (the weekly Claude session reads
// this and nothing else). Needs EVAL_GITHUB_TOKEN with issues:write and EVAL_GITHUB_REPO owner/name.
function issueBody(report, max = 8) {
  const fresh = report.checks.flatMap((c) => (c.findings || []).filter((f) => f.isNew && f.severity !== "low").map((f) => ({ ...f, check: c.key })))
    .sort((a, b) => SEV[a.severity] - SEV[b.severity]);
  const lines = [report.issueIntro || `Live checks ${report.startedAt.slice(0, 10)}. New findings only (${Math.min(fresh.length, max)} of ${fresh.length}); full report: Data health > Live checks.`, ""];
  for (const f of fresh.slice(0, max)) lines.push(`- [${f.severity}] ${f.title} (${f.check}, id ${f.fp}): ${String(f.detail).replace(/\s+/g, " ").slice(0, 300)}`);
  const samples = report.checks.find((c) => c.key === "why_cheap")?.cases?.filter((x) => x.headline).slice(0, 3);
  if (samples?.length) lines.push("", "Why-cheap answers to grade (eval/rubrics/why-cheap.md):", ...samples.map((x) => `- ${x.symbol}: ${x.verdict}. ${x.headline} (run #${x.runId})`));
  return { fresh: fresh.length, body: lines.join("\n") };
}

async function postIssue(report, { fetchImpl = fetch, env = process.env, title = null } = {}) {
  if (!env.EVAL_GITHUB_TOKEN || !env.EVAL_GITHUB_REPO) return { skipped: "EVAL_GITHUB_TOKEN / EVAL_GITHUB_REPO not set" };
  const { fresh, body } = issueBody(report);
  if (!fresh) return { skipped: "no new high or medium findings" };
  const res = await fetchImpl(`https://api.github.com/repos/${env.EVAL_GITHUB_REPO}/issues`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.EVAL_GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "Content-Type": "application/json", "User-Agent": "pif-evals" },
    body: JSON.stringify({ title: title || `Live checks ${report.startedAt.slice(0, 10)}: ${fresh} new finding${fresh === 1 ? "" : "s"}`, body, labels: ["eval-finding"] }),
  });
  if (!res.ok) throw new Error(`GitHub issue: HTTP ${res.status}`);
  const j = await res.json();
  return { url: j.html_url, number: j.number };
}

// Weekly run, off unless EVALS_WEEKLY=1: Mondays after 10:00 UTC, once per ISO week (the newest report decides, so
// a restart doesn't repeat it). Uses the job registry and its lock. The older AGENT_EVALS_WEEKLY / AGENT_EVALS_NIGHTLY
// flags turn on this weekly run too (their nightly job wrote the database from a second process, so it is gone).
function schedule({ jobs = require("./platform/jobs") } = {}) {
  const env = process.env;
  if (env.EVALS_WEEKLY !== "1" && env.AGENT_EVALS_WEEKLY !== "1" && env.AGENT_EVALS_NIGHTLY !== "1") return false;
  jobs.register("evals:weekly", { everyMs: 60 * 60e3, delayMs: 5 * 60e3, fn: async () => {
    const now = new Date();
    if (now.getUTCDay() !== 1 || now.getUTCHours() < 10) return;
    if (await require("./llm/quota").paused()) return;   // out of AI credits: wait, no report full of errors
    const last = list().find((r) => r.trigger === "weekly");
    if (last && now - new Date(last.startedAt) < 6 * 864e5) return;
    const report = await run({ trigger: "weekly" });
    try { const r = await postIssue(report); if (r.url) console.log(`[evals] findings posted: ${r.url}`); } catch (e) { console.error("[evals] issue post failed:", e.message); }
  } });
  return true;
}

module.exports = { run, list, get, markdown, postIssue, issueBody, fingerprint, schedule, scoreWhyCheap, checkFinviz, checkFinra, checkScreenNl, checkWhyCheap, makeBudget, isRunning: () => Boolean(running), CHECK_KEYS, LABELS };
