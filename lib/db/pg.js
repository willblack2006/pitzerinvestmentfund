// Postgres driver for the db facade (same shape as sqlite.js, but every call really is async).
// Needs DATABASE_URL (or PG_URL). SSL is on only when PG_SSL=1 (Render's external URL).
const { Pool, types } = require("pg");
const { keyMapper } = require("./names");

const MAX_CACHED = 500;
const translated = new Map();   // sql -> { text, order: [names] | null, positional: n }

// Rewrite @name and ? to $n, skipping quotes and comments.
function translate(sql) {
  let hit = translated.get(sql);
  if (hit) return hit;
  let out = "", i = 0, n = 0, named = false, positional = false;
  const order = [], seen = new Map();
  while (i < sql.length) {
    const c = sql[i], d = sql[i + 1];
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < sql.length) { if (sql[j] === c) { if (sql[j + 1] === c) { j += 2; continue; } break; } j++; }
      out += sql.slice(i, j + 1); i = j + 1;
    } else if (c === "-" && d === "-") {
      let j = sql.indexOf("\n", i); if (j < 0) j = sql.length;
      out += sql.slice(i, j); i = j;
    } else if (c === "/" && d === "*") {
      let j = sql.indexOf("*/", i + 2); j = j < 0 ? sql.length : j + 2;
      out += sql.slice(i, j); i = j;
    } else if (c === "@" && /[A-Za-z_]/.test(d || "")) {
      let j = i + 1; while (j < sql.length && /[A-Za-z0-9_]/.test(sql[j])) j++;
      const name = sql.slice(i + 1, j); named = true;
      if (!seen.has(name)) { seen.set(name, ++n); order.push(name); }
      out += "$" + seen.get(name); i = j;
    } else if (c === "?" && !/[0-9]/.test(d || "")) {
      positional = true; out += "$" + (++n); i++;
    } else { out += c; i++; }
  }
  if (named && positional) throw new Error("do not mix @named and ? params in one statement");
  hit = { text: out, order: named ? order : null, count: n };
  if (translated.size >= MAX_CACHED) translated.delete(translated.keys().next().value);
  translated.set(sql, hit);
  return hit;
}

function bind(sql, args) {
  const t = translate(sql);
  let values;
  if (t.order) {
    if (!args || Array.isArray(args)) throw new Error("use an object for @named params, an array only with ?");
    values = t.order.map((k) => {
      if (!(k in args)) throw new Error(`Missing named parameter "${k}"`);
      return args[k] === undefined ? null : args[k];
    });
  } else {
    if (args && !Array.isArray(args) && t.count) throw new Error("use an array for ? params");
    values = (Array.isArray(args) ? args : []).map((v) => (v === undefined ? null : v));
    if (values.length < t.count) throw new Error(`Expected ${t.count} params, got ${values.length}`);
    if (values.length > t.count) values.length = t.count;
  }
  return { text: t.text, values };
}

const toNum = (v) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) && /^-?\d+$/.test(v)) throw new Error(`integer ${v} is beyond 2^53`);
  return n;
};
const typeParsers = {
  getTypeParser(oid, fmt) {
    if (oid === 20) return toNum;                      // int8: COUNT, SUM
    if (oid === 1700) return (v) => Number(v);         // numeric
    if (oid === 16) return (v) => (v === "t" ? 1 : 0); // bool -> 1/0 like SQLite
    return types.getTypeParser(oid, fmt);
  },
};

let pool = null;
function getPool() {
  if (pool) return pool;
  const url = process.env.DATABASE_URL || process.env.PG_URL;
  if (!url) throw new Error("DB_DRIVER=postgres needs DATABASE_URL");
  const stmt = Number(process.env.PG_STATEMENT_TIMEOUT_MS) || 15000;
  pool = new Pool({
    connectionString: url,
    max: Number(process.env.PG_POOL_MAX) || 5,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    application_name: "pif",
    ssl: process.env.PG_SSL === "1" ? { rejectUnauthorized: false } : undefined,
    options: `-c statement_timeout=${stmt} -c idle_in_transaction_session_timeout=${stmt * 2 + 5000} -c search_path=${process.env.PG_SEARCH_PATH || "app,facts,cache,public"}`,
    types: typeParsers,
  });
  pool.on("error", () => {});   // idle client errors must not crash the process
  return pool;
}

const identityTables = new Map();   // table -> bool (has an identity "id" column)
async function hasIdentityId(q, table) {
  if (identityTables.has(table)) return identityTables.get(table);
  const r = await q("SELECT 1 FROM information_schema.columns WHERE table_schema = ANY (current_schemas(false)) AND table_name = $1 AND column_name = 'id' AND is_identity = 'YES' LIMIT 1", [table]);
  const ok = r.rows.length > 0;
  identityTables.set(table, ok);
  return ok;
}

// Code that was written for SQLite tests error text (`String(e).includes("UNIQUE")`): keep those checks working.
const CONSTRAINT = { "23505": "UNIQUE", "23503": "FOREIGN KEY", "23502": "NOT NULL", "23514": "CHECK" };
function sqliteLike(e) {
  const kind = CONSTRAINT[e && e.code];
  if (kind) e.message = `${kind} constraint failed: ${e.constraint || e.column || ""} (${e.message})`;
  return e;
}

// q is pool.query or client.query
function api(q) {
  const exec = async (sql, args) => {
    const { text, values } = bind(sql, args);
    let res;
    try { res = await q(text, values); } catch (e) { throw sqliteLike(e); }
    return { res, sql };
  };
  const rows = (res, sql) => {
    const map = keyMapper(sql, res.fields.map((f) => f.name));
    return res.rows.map(map);
  };
  return {
    async one(sql, args) { const { res } = await exec(sql, args); return res.rows.length ? rows(res, sql)[0] : null; },
    async many(sql, args) { const { res } = await exec(sql, args); return rows(res, sql); },
    async run(sql, args) {
      let text = sql, wantId = false;
      const m = /^\s*INSERT\s+INTO\s+(?:[a-z_]+\.)?([a-z_][a-z0-9_]*)/i.exec(sql);
      if (m && !/\bRETURNING\b/i.test(sql) && (await hasIdentityId(q, m[1].toLowerCase()))) { text = sql.replace(/;?\s*$/, "") + " RETURNING id"; wantId = true; }
      const { res } = await exec(text, args);
      return { changes: res.rowCount ?? 0, lastInsertRowid: wantId && res.rows[0] ? Number(res.rows[0].id) : null };
    },
    async exec(sql) { await q(sql); },
  };
}

module.exports = {
  name: "postgres",
  translate, bind, sqliteLike, getPool,
  ...api((...a) => getPool().query(...a)),
  async begin() {
    const client = await getPool().connect();
    try { await client.query("BEGIN"); } catch (e) { client.release(true); throw e; }
    let done = false;
    const end = async (stmt) => {
      if (done) return; done = true;
      try { await client.query(stmt); client.release(); } catch (e) { client.release(true); if (stmt === "COMMIT") throw e; }
    };
    return { ...api((...a) => client.query(...a)), commit: () => end("COMMIT"), rollback: () => end("ROLLBACK") };
  },
  async close() { if (pool) { const p = pool; pool = null; await p.end(); } },
};
