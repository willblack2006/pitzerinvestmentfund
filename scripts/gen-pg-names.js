// Regenerates lib/db/pgNames.json: every camelCase column name in the SQLite schema (main + wh),
// keyed by its lower-case form. The Postgres driver uses it to restore camelCase keys on SELECT *.
const fs = require("fs");
const path = require("path");
const raw = require("../db");
try { require("../lib/warehouse").attach?.(); } catch { /* warehouse optional */ }
const map = {};
const dbs = ["main"];
try { raw.prepare("SELECT 1 FROM wh.sqlite_master LIMIT 1").get(); dbs.push("wh"); } catch { /* not attached */ }
for (const d of dbs) {
  for (const t of raw.prepare(`SELECT name FROM ${d}.sqlite_master WHERE type='table'`).all()) {
    for (const c of raw.prepare(`SELECT name FROM pragma_table_info('${t.name}', '${d}')`).all()) {
      if (!/[A-Z]/.test(c.name)) continue;
      const k = c.name.toLowerCase();
      if (map[k] && map[k] !== c.name) throw new Error(`two columns fold to ${k}: ${map[k]}, ${c.name}`);
      map[k] = c.name;
    }
  }
}
const sorted = Object.fromEntries(Object.entries(map).sort(([a], [b]) => (a < b ? -1 : 1)));
fs.writeFileSync(path.join(__dirname, "../lib/db/pgNames.json"), JSON.stringify(sorted, null, 1) + "\n");
console.log(Object.keys(sorted).length, "names");
process.exit(0);
