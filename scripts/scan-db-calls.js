// Scans lib/, routes/, middleware/, server.js, seed.js for sync SQLite calls and classifies their shape,
// so the Phase 1 port can be done by a codemod plus a short list of hand fixes.
// Usage: node scripts/scan-db-calls.js [--json]
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const targets = ["lib", "routes", "middleware", "server.js", "seed.js", "scripts"];

function walk(p, out = []) {
  const full = path.join(root, p);
  if (!fs.existsSync(full)) return out;
  if (fs.statSync(full).isDirectory()) fs.readdirSync(full).forEach((f) => walk(path.join(p, f), out));
  else if (p.endsWith(".js")) out.push(p);
  return out;
}

// Shapes, most specific first. Each regex runs on a statement-ish chunk (a line, or a few joined lines).
const SHAPES = [
  ["chained-get", /\bdb\.prepare\([^]*?\)\.get\(/],
  ["chained-all", /\bdb\.prepare\([^]*?\)\.all\(/],
  ["chained-run", /\bdb\.prepare\([^]*?\)\.run\(/],
  ["prepared-const", /\b(const|let|var)\s+\w+\s*=\s*db\.prepare\(/],   // stmt reused later: .get/.all/.run on a variable
  ["exec", /\bdb\.exec\(/],
  ["transaction", /\bdb\.transaction\(/],
  ["pragma", /\bdb\.pragma\(/],
  ["other-db-prepare", /\bdb\.prepare\(/],
];

function scanFile(rel) {
  const src = fs.readFileSync(path.join(root, rel), "utf8");
  const lines = src.split("\n");
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/\bdb\.(prepare|exec|transaction|pragma)\(/.test(lines[i])) continue;
    const own = lines[i];
    const chunk = lines.slice(i, i + 4).join("\n");   // a call can wrap onto the next lines
    // exec / transaction / pragma are decided by the line itself so a following prepare doesn't hide them
    const direct = /\bdb\.(exec|transaction|pragma)\(/.exec(own);
    const shape = direct ? direct[1] : (SHAPES.find(([, re]) => re.test(chunk)) || ["unknown"])[0];
    hits.push({ line: i + 1, shape, text: lines[i].trim().slice(0, 110) });
  }
  const usesDb = /require\((["'`])(\.\.?\/)+db\1\)/.test(src) || /require\((["'`])\.\/db\1\)/.test(src);
  const syncFns = (src.match(/^\s*(?:module\.exports\.)?function\s+\w+|^\s*(?:const|let)\s+\w+\s*=\s*\(?[\w, ]*\)?\s*=>/gm) || []).length;
  return { file: rel, usesDb, hits, syncFns };
}

const files = targets.flatMap((t) => walk(t)).map(scanFile).filter((f) => f.hits.length);
const byShape = {};
files.forEach((f) => f.hits.forEach((h) => { byShape[h.shape] = (byShape[h.shape] || 0) + 1; }));
const total = files.reduce((n, f) => n + f.hits.length, 0);

if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ total, files: files.length, byShape, perFile: files.map((f) => ({ file: f.file, calls: f.hits.length })) }, null, 1));
} else {
  console.log(`${total} db calls in ${files.length} files\n`);
  console.log("By shape:");
  Object.entries(byShape).sort((a, b) => b[1] - a[1]).forEach(([s, n]) => console.log(`  ${String(n).padStart(4)}  ${s}`));
  console.log("\nBusiest files:");
  files.sort((a, b) => b.hits.length - a.hits.length).slice(0, 25).forEach((f) => console.log(`  ${String(f.hits.length).padStart(4)}  ${f.file}`));
}
