// Dry-run-first codemod for the Phase 1 port: rewrites the common sync shapes to the async facade.
//   db.prepare(SQL).get(ARGS)  ->  await adb.one(SQL, ARGS)
//   db.prepare(SQL).all(ARGS)  ->  await adb.many(SQL, ARGS)
//   db.prepare(SQL).run(ARGS)  ->  await adb.run(SQL, ARGS)
//   db.exec(SQL)               ->  await adb.exec(SQL)
// Several positional args become an array: .get(a, b) -> adb.one(SQL, [a, b]). One object/array arg is passed as is.
// It does NOT make enclosing functions async, add the require line, or touch db.transaction, prepared
// statements kept in variables, or db.pragma. Those are listed under "needs a human"; guesses worth a
// second look are listed as "check".
// Usage: node scripts/codemod-db-calls.js <file> [--write]     (default: prints a diff-like preview only)
const fs = require("fs");

// Index just past the bracket that closes the one opening at `i`, skipping strings, templates and comments.
function closeAt(src, i) {
  const open = src[i], pairs = { "(": ")", "[": "]", "{": "}" };
  const stack = [pairs[open]];
  for (let j = i + 1; j < src.length; j++) {
    const c = src[j];
    if (c === "/" && src[j + 1] === "/") { j = src.indexOf("\n", j); if (j < 0) return -1; continue; }
    if (c === "/" && src[j + 1] === "*") { j = src.indexOf("*/", j) + 1; if (j < 1) return -1; continue; }
    if (c === '"' || c === "'") { for (j++; j < src.length && src[j] !== c; j++) if (src[j] === "\\") j++; continue; }
    if (c === "`") {
      for (j++; j < src.length && src[j] !== "`"; j++) {
        if (src[j] === "\\") j++;
        else if (src[j] === "$" && src[j + 1] === "{") { const e = closeAt(src, j + 1); if (e < 0) return -1; j = e - 1; }
      }
      continue;
    }
    if (pairs[c]) stack.push(pairs[c]);
    else if (c === stack[stack.length - 1]) { stack.pop(); if (!stack.length) return j + 1; }
  }
  return -1;
}

// Splits "a, b, {c: d}" at top-level commas.
function splitArgs(text) {
  const parts = []; let depth = 0, start = 0;
  for (let j = 0; j < text.length; j++) {
    const c = text[j];
    if (c === '"' || c === "'") { for (j++; j < text.length && text[j] !== c; j++) if (text[j] === "\\") j++; }
    else if (c === "`") { const e = closeAt("`" + text.slice(j + 1) + "`", 0); /* template: skip to its end */ let k = j + 1; for (; k < text.length && text[k] !== "`"; k++) { if (text[k] === "\\") k++; else if (text[k] === "$" && text[k + 1] === "{") k = closeAt(text, k + 1) - 1; } j = k; }
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === "," && depth === 0) { parts.push(text.slice(start, j)); start = j + 1; }
  }
  const last = text.slice(start);
  if (last.trim()) parts.push(last);
  return parts;
}

const METHOD = { get: "one", all: "many", run: "run" };

function transform(src) {
  let out = "", i = 0, converted = 0;
  const human = [], review = [];
  const re = /\bdb\.(prepare|exec|transaction|pragma)\(/g;
  let m;
  while ((m = re.exec(src))) {
    const line = src.slice(0, m.index).split("\n").length;
    const open = m.index + m[0].length - 1;
    const end = closeAt(src, open);
    if (end < 0) { human.push({ line, why: "could not find the end of the call" }); continue; }
    if (m[1] === "transaction" || m[1] === "pragma") { human.push({ line, why: `db.${m[1]}(...)` }); continue; }
    if (m[1] === "exec") {
      out += src.slice(i, m.index) + "await adb.exec(" + src.slice(open + 1, end - 1) + ")";
      i = end; re.lastIndex = end; converted++; continue;
    }
    // db.prepare(SQL) then .get/.all/.run(ARGS) directly after (whitespace/newlines allowed)
    const after = /^\s*\.(get|all|run)\(/.exec(src.slice(end));
    if (!after) { human.push({ line, why: "prepared statement kept in a variable or used another way" }); continue; }
    const aOpen = end + after[0].length - 1;
    const aEnd = closeAt(src, aOpen);
    if (aEnd < 0) { human.push({ line, why: "could not find the end of the arguments" }); continue; }
    const sql = src.slice(open + 1, end - 1);
    const args = splitArgs(src.slice(aOpen + 1, aEnd - 1));
    const named = /@[A-Za-z_]/.test(sql);   // an object of @named params is passed as is; anything else becomes an array
    const one = args.length === 1 ? args[0].trim() : null;
    let argText;
    if (args.length === 0) argText = "";
    else if (one && (named || one.startsWith("[") || one.startsWith("{"))) argText = ", " + one;
    else {
      argText = ", [" + args.map((a) => a.trim()).join(", ") + "]";
      if (one && /^[A-Za-z_$][\w$]*$/.test(one)) review.push({ line, why: `single argument "${one}" was wrapped in an array; if it already is an array, remove the extra brackets` });
    }
    // `await x.y` awaits y, not x: parenthesize when the result is used with . ?. [ or (
    const tail = /^\s*(\?\.|\.|\[|\()/.test(src.slice(aEnd));
    const call = `await adb.${METHOD[after[1]]}(${sql.trim()}${argText})`;
    out += src.slice(i, m.index) + (tail ? `(${call})` : call);
    i = aEnd; re.lastIndex = aEnd; converted++;
  }
  out += src.slice(i);
  return { out, converted, human, review };
}

if (require.main === module) {
  const file = process.argv[2];
  if (!file) { console.error("usage: node scripts/codemod-db-calls.js <file> [--write]"); process.exit(1); }
  const src = fs.readFileSync(file, "utf8");
  const { out, converted, human, review } = transform(src);
  console.log(`${file}: ${converted} call(s) rewritten, ${human.length} need a human`);
  human.forEach((h) => console.log(`  line ${h.line}: ${h.why}`));
  review.forEach((h) => console.log(`  check line ${h.line}: ${h.why}`));
  if (process.argv.includes("--write")) fs.writeFileSync(file, out);
  else if (out !== src) {
    const a = src.split("\n"), b = out.split("\n");
    // Line-aligned preview is only meaningful when the line count is unchanged; otherwise print the new text.
    a.forEach((l, k) => { if (b.length === a.length && l !== b[k]) console.log(`- ${l.trim()}\n+ ${b[k].trim()}`); });
    if (b.length !== a.length) console.log("(line count changed; run with --write on a copy and diff it)");
  }
}

module.exports = { transform, closeAt, splitArgs };
