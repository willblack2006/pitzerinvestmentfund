// Fails a PR that edits files outside its lane. Rules: docs/build/ownership.json (see RULES.md).
// Lane comes from the PR's `lane:X` label; files the PR body lists under
// "Files outside my lane" are allowed. No lane label = a warning, not a failure.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const globToRe = (g) => new RegExp("^" + g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*") + "$");
const matches = (file, globs) => globs.some((g) => globToRe(g).test(file));

function listedFiles(body = "") {
  const m = body.match(/## Files outside my lane[^\n]*\n([\s\S]*?)(\n## |$)/i);
  if (!m) return [];
  return m[1].split("\n").map((l) => l.replace(/^\s*[-*]\s*/, "").replace(/`/g, "").trim()).filter((l) => l && l !== "-" && !l.startsWith("<"));
}

// Returns the files a PR may not touch ([] = ok). `lane` null = unknown lane.
function violations({ files, lane, rules, body = "" }) {
  const allowed = [...(rules.always || []), ...listedFiles(body)];
  if (lane) allowed.push(...(rules.lanes[lane] || []));
  if (lane === "A") allowed.push(...(rules.sharedFiles || []));
  return files.filter((f) => !matches(f, allowed));
}

function main() {
  const rules = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "docs", "build", "ownership.json"), "utf8"));
  const event = process.env.EVENT_PATH ? JSON.parse(fs.readFileSync(process.env.EVENT_PATH, "utf8")) : {};
  const pr = event.pull_request || {};
  const labels = (pr.labels || []).map((l) => l.name);
  const lane = (labels.find((l) => /^lane:[ABC]$/.test(l)) || "").slice(5) || null;
  if (!lane) { console.log("No lane:A|B|C label on this PR; skipping the ownership check."); return; }
  const files = execFileSync("git", ["diff", "--name-only", `${process.env.BASE_SHA}...${process.env.HEAD_SHA}`], { encoding: "utf8" }).split("\n").filter(Boolean);
  const bad = violations({ files, lane, rules, body: pr.body || "" });
  if (bad.length) {
    console.error(`Lane ${lane} may not edit:\n  ${bad.join("\n  ")}\nOwn them in docs/build/ownership.json, or list them under "Files outside my lane" in the PR body.`);
    process.exit(1);
  }
  console.log(`Ownership ok for lane ${lane} (${files.length} files).`);
}

if (require.main === module) main();
module.exports = { violations, listedFiles, matches };
