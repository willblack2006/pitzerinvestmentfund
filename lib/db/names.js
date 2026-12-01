// Postgres folds unquoted column names to lower case (updatedAt comes back as updatedat). This puts the
// camelCase spelling back so ported code sees the same row keys as with SQLite.
// Order: a camelCase token in the SQL text itself (covers `AS maxId` aliases), then the schema map.
const known = require("./pgNames.json");

const TOKEN = /[A-Za-z_][A-Za-z0-9_]*/g;
function tokensIn(sql) {
  const m = new Map();
  for (const tok of sql.match(TOKEN) || []) {
    if (!/[A-Z]/.test(tok)) continue;
    const k = tok.toLowerCase();
    if (!m.has(k)) m.set(k, tok);
  }
  return m;
}

// Returns a function that renames one result row's keys. `fields` are the column names pg reported.
function keyMapper(sql, fields) {
  const fromSql = tokensIn(sql);
  const map = {};
  let any = false;
  for (const f of fields) {
    if (/[A-Z]/.test(f)) continue;   // already mixed case (quoted alias)
    const want = fromSql.get(f) || known[f];
    if (want && want !== f) { map[f] = want; any = true; }
  }
  if (!any) return (row) => row;
  return (row) => {
    const out = {};
    for (const k of Object.keys(row)) out[map[k] || k] = row[k];
    return out;
  };
}

module.exports = { keyMapper, tokensIn, known };
