// SQLite driver for the db facade: wraps the existing libsql connection from db.js, so the
// @named-parameter rewriting and row cleanup there keep working. Everything here is sync
// underneath; the facade makes it async so callers are already written for Postgres.
const raw = require("../../db");

const MAX_CACHED = 500;
const stmts = new Map();
function prep(sql, args) {
  // An array with @names would bind by order of first appearance, silently: refuse it.
  if (Array.isArray(args) && /@[A-Za-z_]/.test(sql)) throw new Error("use an object for @named params, an array only with ?");
  let s = stmts.get(sql);
  if (!s) {
    if (stmts.size >= MAX_CACHED) stmts.delete(stmts.keys().next().value);
    s = raw.prepare(sql);
    stmts.set(sql, s);
  }
  return s;
}

// args: an array (positional ?), a plain object (@named), or undefined.
// A statement that threw (a UNIQUE violation, say) can be left unusable by libsql, so drop it from the cache
// and the next call with the same SQL prepares a fresh one.
const call = (stmt, method, args, sql) => {
  try { return Array.isArray(args) ? stmt[method](...args) : args === undefined ? stmt[method]() : stmt[method](args); }
  catch (e) { stmts.delete(sql); throw e; }
};

module.exports = {
  name: "sqlite",
  one: (sql, args) => call(prep(sql, args), "get", args, sql) ?? null,
  many: (sql, args) => call(prep(sql, args), "all", args, sql),
  run: (sql, args) => {
    const r = call(prep(sql, args), "run", args, sql);
    return { changes: r.changes, lastInsertRowid: r.lastInsertRowid };
  },
  exec: (sql) => { raw.exec(sql); },
  begin: () => { raw.exec("BEGIN"); },
  commit: () => { raw.exec("COMMIT"); },
  rollback: () => { try { raw.exec("ROLLBACK"); } catch { /* nothing open */ } },
  close: () => { raw.close(); },
};
