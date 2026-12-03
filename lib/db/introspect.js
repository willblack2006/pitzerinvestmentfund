// Does this table or column exist? Works on both drivers (replaces PRAGMA table_info / sqlite_master checks).
const adb = require("./index");

async function hasTable(name) {
  if (adb.driver === "postgres") return !!(await adb.one("SELECT 1 AS ok FROM information_schema.tables WHERE table_schema = ANY (current_schemas(false)) AND table_name = ?", [name.toLowerCase()]));
  return !!(await adb.one("SELECT 1 AS ok FROM sqlite_master WHERE type IN ('table','view') AND name = ?", [name]));
}

async function hasColumn(table, column) {
  if (adb.driver === "postgres") return !!(await adb.one("SELECT 1 AS ok FROM information_schema.columns WHERE table_schema = ANY (current_schemas(false)) AND table_name = ? AND column_name = ?", [table.toLowerCase(), column.toLowerCase()]));
  return !!(await adb.one("SELECT 1 AS ok FROM pragma_table_info(?) WHERE name = ?", [table, column]));
}

module.exports = { hasTable, hasColumn };
