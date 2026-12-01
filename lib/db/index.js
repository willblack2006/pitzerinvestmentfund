// The async db facade. All new and ported code talks to the database through this, never through
// `db.prepare(...)`, so one switch (DB_DRIVER=postgres, later) moves the whole app to Postgres.
//
//   const adb = require("../lib/db");          // keep this name; the lint test looks for `adb.`
//   const row  = await adb.one("SELECT * FROM positions WHERE symbol = @symbol", { symbol });  // row or null
//   const rows = await adb.many("SELECT * FROM positions");                                    // array
//   const { changes, lastInsertRowid } = await adb.run("UPDATE ...", args);
//   await adb.tx(async (t) => { await t.run(...); return t.one(...); });   // commits, or rolls back on throw
//
// args: a plain object for @named params, or an array for positional ?.
// Only one transaction runs at a time and other calls wait for it, so a transaction's statements
// never interleave with other requests' (a single SQLite connection has one open transaction).
// A call made inside the tx callback (even through adb, not t) joins that transaction.
const { AsyncLocalStorage } = require("node:async_hooks");
const sqlite = require("./sqlite");
const txContext = new AsyncLocalStorage();

const driverName = () => process.env.DB_DRIVER || "sqlite";
function pick() {   // throws; callers below turn that into a rejected promise
  const name = driverName();
  if (name === "sqlite") return sqlite;
  throw new Error(`DB_DRIVER=${name} is not implemented yet (Phase 1)`);
}

let lock = Promise.resolve();   // tail of the queue of waiting calls

// Run fn after everything queued before it, and make later calls wait for it.
function serialize(fn) {
  const result = lock.then(fn);
  lock = result.then(() => {}, () => {});
  return result;
}

const direct = (driver) => ({
  one: async (sql, args) => driver.one(sql, args),
  many: async (sql, args) => driver.many(sql, args),
  run: async (sql, args) => driver.run(sql, args),
  exec: async (sql) => driver.exec(sql),
});

// Inside a transaction: run now, on its connection. Outside: wait in the queue.
const route = (method) => (...args) => {
  const t = txContext.getStore();
  if (t) return t[method](...args);
  let driver;
  try { driver = pick(); } catch (err) { return Promise.reject(err); }
  return serialize(() => driver[method](...args));
};

const adb = {
  get driver() { return driverName(); },
  one: route("one"),
  many: route("many"),
  run: route("run"),
  exec: route("exec"),
  tx(fn) {
    if (txContext.getStore()) return Promise.reject(new Error("adb.tx cannot be nested"));
    let driver;
    try { driver = pick(); } catch (err) { return Promise.reject(err); }
    return serialize(async () => {
      const t = direct(driver);
      driver.begin();
      try {
        const out = await txContext.run(t, () => fn(t));
        driver.commit();
        return out;
      } catch (err) {
        driver.rollback();
        throw err;
      }
    });
  },
};

module.exports = adb;
