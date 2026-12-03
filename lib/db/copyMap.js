// Where each Postgres table's data comes from in the SQLite files (used by scripts/pg-copy.js and pg-verify.js).
// Returns { file: "main"|"wh", table, where?, idOffset? } or null when the table has no SQLite source (it starts empty).
const INTERNAL_ID_OFFSET = 1e9; // app.events_internal ids start at 1e9 so they never collide with facts.events ids

function sourceFor(schema, table, has) {
  // has(file, table) -> boolean: does that SQLite file contain the table?
  if (schema === "facts" && table === "events") return !has("wh", "alt_events") ? null : { file: "wh", table: "alt_events", where: "license = 'redistributable'" };
  if (schema === "app" && table === "events_internal") return !has("wh", "alt_events") ? null : { file: "wh", table: "alt_events", where: "license IS NOT 'redistributable'", idOffset: INTERNAL_ID_OFFSET };
  const names = table === "form4_seen" ? ["form4_seen", "form4_seen4_seen"] : [table];
  for (const file of schema === "app" ? ["main", "wh"] : ["wh", "main"]) {
    for (const t of names) if (has(file, t)) return { file, table: t };
  }
  return null;
}

module.exports = { sourceFor, INTERNAL_ID_OFFSET };
