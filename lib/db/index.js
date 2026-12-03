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
//
// Rules for tx callbacks (the Phase 1 port depends on them):
//  - await only adb / t calls inside. Do fetches, file reads and other waiting BEFORE adb.tx. A callback
//    that waits on outside work can deadlock (that work may itself queue behind this tx) and, while the
//    old sync db.prepare() code still exists, lets other requests' sync writes land inside the open tx.
//  - A tx that takes longer than TX_TIMEOUT_MS (default 30000) is rolled back and rejected; later calls
//    on its tx object reject too, so stray timers can't write after it ended.
const { AsyncLocalStorage } = require("node:async_hooks");
const txContext = new AsyncLocalStorage();

const driverName = () => process.env.DB_DRIVER || "sqlite";
function pick() {   // throws; callers below turn that into a rejected promise
  const name = driverName();
  if (name === "sqlite") return require("./sqlite");   // lazy: loading it opens pif.db
  if (name === "postgres") return require("./pg");
  throw new Error(`DB_DRIVER=${name} is not implemented yet (Phase 1)`);
}

let lock = Promise.resolve();   // tail of the queue of waiting calls

// Run fn after everything queued before it, and make later calls wait for it.
function serialize(fn) {
  const result = lock.then(fn);
  lock = result.then(() => {}, () => {});
  return result;
}

const direct = (driver, state) => {
  const guard = (fn) => async (...a) => {
    if (state.closed) throw new Error("adb transaction is closed (the tx callback finished, failed or timed out)");
    return fn(...a);
  };
  return {
    one: guard((sql, args) => driver.one(sql, args)),
    many: guard((sql, args) => driver.many(sql, args)),
    run: guard((sql, args) => driver.run(sql, args)),
    exec: guard((sql) => driver.exec(sql)),
  };
};

// DB_SQL_LOG: tell db.js which file made the call (the async hop loses it from the stack).
const callerFile = () => {
  const line = new Error().stack.split("\n").slice(2).find((l) => !/\/lib\/db\//.test(l) && !/node:internal/.test(l)) || "";
  const m = line.match(/\(?([^()\s]+):\d+:\d+\)?$/);
  return m ? require("path").relative(require("path").join(__dirname, "../.."), m[1]) : "?";
};
const tagged = (fn) => {
  if (!process.env.DB_SQL_LOG) return fn;
  const file = callerFile();
  return () => { globalThis.__pifSqlCaller = file; try { return fn(); } finally { globalThis.__pifSqlCaller = null; } };
};

// Inside a transaction: run now, on its connection. Outside: wait in the queue.
const route = (method) => (...args) => {
  const t = txContext.getStore();
  if (t) return tagged(() => t[method](...args))();   // inside a tx: a closed one rejects (see direct())
  let driver;
  try { driver = pick(); } catch (err) { return Promise.reject(err); }
  // Postgres reads outside a tx go straight to the pool; writes keep the one-at-a-time queue.
  if (driver.name === "postgres" && (method === "one" || method === "many")) return driver[method](...args);
  return serialize(tagged(() => driver[method](...args)));
};

const adb = {
  get driver() { return driverName(); },
  one: route("one"),
  many: route("many"),
  run: route("run"),
  exec: route("exec"),
  close: () => serialize(() => pick().close()),
  tx(fn) {
    if (txContext.getStore()) return Promise.reject(new Error("adb.tx cannot be nested"));
    let driver;
    try { driver = pick(); } catch (err) { return Promise.reject(err); }
    return serialize(async () => {
      const state = { closed: false };
      const handle = (await driver.begin()) || driver;   // pg returns its own client handle; sqlite uses the shared connection
      const t = direct(handle, state);
      const limit = Number(process.env.TX_TIMEOUT_MS) || 30000;
      let timer;
      try {
        const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`adb.tx timed out after ${limit} ms`)), limit); });
        const work = txContext.run(t, () => fn(t));
        work.catch(() => {});   // a late failure after a timeout must not crash the process
        const out = await Promise.race([work, timeout]);
        state.closed = true;
        await handle.commit();
        return out;
      } catch (err) {
        state.closed = true;
        await handle.rollback();
        throw err;
      } finally {
        clearTimeout(timer);
      }
    });
  },
};

module.exports = adb;
