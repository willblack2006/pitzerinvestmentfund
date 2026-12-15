// Persona sweep, last step (free, no model): merges .sweep/findings/*.json, dedupes them against the committed backlog
// eval/sweep/backlog.json with the same fingerprint the live checks use (lib/evalLive.js), ranks them and writes
// .sweep/report.md. Usage: npm run sweep:report [-- --issue] [-- --dry]
//   --issue  also open ONE GitHub issue labelled eval-finding with only the NEW high/medium findings (needs
//            EVAL_GITHUB_TOKEN and EVAL_GITHUB_REPO), so the weekly fixer (docs/eval-fixer.md) picks them up.
//   --dry    don't update the backlog file.
// Backlog statuses (edit by hand or in a fix PR): open | fixed | wontfix. A wontfix finding is never reported again;
// a fixed one that comes back is reported as new.
const fs = require("node:fs");
const path = require("node:path");
const { fingerprint, issueBody, postIssue } = require("../lib/evalLive");

const ROOT = path.join(__dirname, "..");
const SEV = { high: 0, medium: 1, low: 2 };
const EFFORT = { s: 0, m: 1, l: 2 };

function readFindings(dir) {
  const out = [];
  const bad = [];
  if (!fs.existsSync(dir)) return { out, bad };
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    const source = path.basename(f, ".json");
    let arr;
    try { arr = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); } catch (e) { bad.push(`${f}: ${e.message}`); continue; }
    if (!Array.isArray(arr)) { bad.push(`${f}: not an array`); continue; }
    for (const x of arr.slice(0, 12)) {
      if (!x || !SEV.hasOwnProperty(x.severity) || !x.title) { bad.push(`${f}: skipped an item without severity/title`); continue; }
      out.push({ source, severity: x.severity, title: String(x.title).slice(0, 140), where: String(x.where || ""), detail: String(x.detail || ""), fix: String(x.fix || ""), effort: EFFORT.hasOwnProperty(x.effort) ? x.effort : "m" });
    }
  }
  return { out, bad };
}

// Two personas often report one problem in different words. Same CSS selector in the detail (axe findings), or the
// same page plus mostly the same title words, counts as one finding; it keeps the higher severity and every source.
const STOP = new Set("a an the on in of to is are and or for with at by page fails not no too".split(" "));
const words = (t) => new Set(String(t).toLowerCase().replace(/[^a-z0-9$ ]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)));
const selectors = (t) => new Set(String(t).match(/(?:^|[\s'"(])(\.[a-z][\w-]{3,}|[a-z]+\[[^\]]{3,}\])/gi)?.map((s) => s.trim().replace(/^['"(]/, "")) || []);
function similar(a, b) {
  const sa = selectors(a.detail), sb = selectors(b.detail);
  if ([...sa].some((s) => sb.has(s))) return true;
  if (!a.where || a.where.split(",")[0].trim() !== b.where.split(",")[0].trim()) return false;
  const quoted = (t) => new Set(String(t).match(/"[^"]{8,}"/g) || []);
  const qb = quoted(b.detail);
  if ([...quoted(a.detail)].some((q) => qb.has(q))) return true;
  const wa = words(a.title), wb = words(b.title);
  const inter = [...wa].filter((w) => wb.has(w)).length;
  return inter / Math.min(wa.size, wb.size || 1) >= 0.5;
}

// Rank: severity, then how many sources reported it, then how many hit the same place, then cheaper fixes first.
function merge(findings, backlog, now = new Date().toISOString()) {
  const groups = [];
  for (const f of [...findings].sort((a, b) => SEV[a.severity] - SEV[b.severity])) {
    f.fp = fingerprint(f.source.startsWith("review-") ? f.source : `persona:${f.source}`, f);
    const g = groups.find((x) => x.fp === f.fp || similar(x, f));
    if (!g) { groups.push({ ...f, sources: [f.source], alsoFp: [] }); continue; }
    if (!g.sources.includes(f.source)) g.sources.push(f.source);
    if (f.fp !== g.fp) g.alsoFp.push(f.fp);
  }
  const list = groups;
  const whereCount = {};
  for (const f of list) if (f.where) whereCount[f.where] = (whereCount[f.where] || 0) + 1;
  const kept = [];
  for (const f of list) {
    const k = backlog[f.fp];
    if (k?.status === "wontfix" || f.alsoFp.some((fp) => backlog[fp]?.status === "wontfix")) continue;
    f.isNew = !k || k.status === "fixed";
    f.hits = whereCount[f.where] || 1;
    backlog[f.fp] = { title: f.title, severity: f.severity, source: f.sources.join(", "), where: f.where, status: "open", firstSeen: f.isNew ? now : k.firstSeen, lastSeen: now };
    kept.push(f);
  }
  kept.sort((a, b) => SEV[a.severity] - SEV[b.severity] || b.sources.length - a.sources.length || b.hits - a.hits || EFFORT[a.effort] - EFFORT[b.effort]);
  return kept;
}

function markdown(ranked, { bad = [], date = new Date().toISOString() } = {}) {
  const c = (s) => ranked.filter((f) => f.severity === s).length;
  const lines = [`# PIF sweep ${date.slice(0, 16).replace("T", " ")} UTC`, "", `${ranked.length} findings: ${c("high")} high, ${c("medium")} medium, ${c("low")} low; ${ranked.filter((f) => f.isNew).length} new.`, ""];
  ranked.forEach((f, i) => lines.push(`${i + 1}. **[${f.severity}] ${f.title}** (${f.sources.join(" + ")}, ${f.where || "general"}, effort ${f.effort}${f.isNew ? ", new" : ""}, id ${f.fp})`, `   ${f.detail.replace(/\s+/g, " ")}`, ...(f.fix ? [`   Fix: ${f.fix.replace(/\s+/g, " ")}`] : [])));
  if (bad.length) lines.push("", "Skipped input:", ...bad.map((b) => `- ${b}`));
  return lines.join("\n");
}

async function main(argv = process.argv.slice(2)) {
  const backlogFile = path.join(ROOT, "eval", "sweep", "backlog.json");
  let backlog = {};
  try { backlog = JSON.parse(fs.readFileSync(backlogFile, "utf8")); } catch { /* first run */ }
  const { out, bad } = readFindings(path.join(ROOT, ".sweep", "findings"));
  const ranked = merge(out, backlog);
  const md = markdown(ranked, { bad });
  fs.mkdirSync(path.join(ROOT, ".sweep"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, ".sweep", "report.md"), md);
  if (!argv.includes("--dry")) fs.writeFileSync(backlogFile, JSON.stringify(Object.fromEntries(Object.entries(backlog).sort()), null, 1) + "\n");
  console.log(md);
  if (argv.includes("--issue")) {
    const date = new Date().toISOString();
    const report = { startedAt: date, issueIntro: `Persona sweep ${date.slice(0, 10)}. New findings only; full list: .sweep/report.md in the session that ran it.`,
      checks: [...new Set(ranked.map((f) => f.source))].map((s) => ({ key: s, findings: ranked.filter((f) => f.source === s).map((f) => ({ ...f, detail: `${f.where} ${f.detail} Fix: ${f.fix}` })) })) };
    const r = await postIssue(report, { title: `Persona sweep ${date.slice(0, 10)}: ${issueBody(report).fresh} new findings` });
    console.log(r.url ? `Issue: ${r.url}` : `No issue: ${r.skipped}`);
  }
}

module.exports = { readFindings, merge, markdown };
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
