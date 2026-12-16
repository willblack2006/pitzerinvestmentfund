// Boots the real server on a random port against a throwaway SQLite file, so API tests
// exercise the exact production code path without touching the fund's database.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PASSWORD = "test-edit-password";       // the server's EDIT_PASSWORD (first-admin setup only)
const ADMIN_PASSWORD = "test-admin-password";

// `dir` reuses an existing database folder (to restart against the same data).
// On Postgres each server process gets its own cloned database (the suite preload runs in the child too); shareDb: true
// makes it use the test process's database instead, for tests that read or write rows directly (dbRun/dbOne).
// Servers a failed test never stopped must not keep the test process (and CI) alive.
const liveChildren = new Set();
process.on("exit", () => { for (const c of liveChildren) { try { c.kill("SIGKILL"); } catch { /* gone */ } } });

// Random ports can collide with another test file's server; retry on EADDRINUSE.
async function startServer(opts = {}) {
  for (let attempt = 1; ; attempt++) {
    try { return await startServerOnce(opts); }
    catch (err) { if (attempt >= 4 || !/EADDRINUSE/.test(err.message)) throw err; }
  }
}

async function startServerOnce({ dir = fs.mkdtempSync(path.join(os.tmpdir(), "pif-test-")), env = {}, shareDb = false } = {}) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env,
      PORT: String(port),
      DB_PATH: path.join(dir, "test.db"),
      EDIT_PASSWORD: PASSWORD,
      DISABLE_SCHEDULER: "true",
      PIF_TEST_IPC: "1",
      AUTO_REFRESH_PRICES: "false",
      ...(shareDb ? { PG_SUITE_TEMPLATE: "" } : {}),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  liveChildren.add(child);
  child.on("exit", () => liveChildren.delete(child));
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`server did not start:\n${log}`)), 15000);
    child.stdout.on("data", () => { if (log.includes("running on")) { clearTimeout(t); resolve(); } });
    child.on("exit", (code) => reject(new Error(`server exited ${code}:\n${log}`)));
  });
  const base = `http://localhost:${port}`;

  // Sessions are cookies. `auth: true` acts as the first admin (who can also trade), created
  // on first use through the one-time setup; `member: cookie` acts as that member.
  let adminCookie = null;
  // SQLite: direct SQL from a test runs inside the server process (over the IPC channel), so only one process
  // ever writes the file. Two libsql processes writing it at once left indexes out of step with their table.
  let ipcSeq = 0;
  const ipcWaiting = new Map();
  child.on("message", (m) => {
    if (!m || m.type !== "pif-test-sql" || !ipcWaiting.has(m.id)) return;
    const { resolve, reject } = ipcWaiting.get(m.id);
    ipcWaiting.delete(m.id);
    m.ok ? resolve(m.value) : reject(new Error(m.error));
  });
  function viaServer(method, sql, args) {
    return new Promise((resolve, reject) => {
      const id = ++ipcSeq;
      ipcWaiting.set(id, { resolve, reject });
      child.send({ type: "pif-test-sql", id, method, sql, args });
    });
  }

  async function ensureAdmin() {
    if (adminCookie) return adminCookie;
    const r = await api("/api/auth/setup", { method: "POST", body: { setupPassword: PASSWORD, name: "Test Admin", email: "admin@test.edu", password: ADMIN_PASSWORD } });
    if (r.status === 409 && shareDb) {
      // A shared Postgres DB (shareDb) already has the admin from an earlier server in this file: sign in instead.
      const l = await api("/api/auth/login", { method: "POST", body: { email: "admin@test.edu", password: ADMIN_PASSWORD } });
      if (l.status !== 200 || !l.cookie) throw new Error(`admin login failed: ${l.status} ${l.text}`);
      adminCookie = l.cookie;
      return adminCookie;
    }
    if (r.status !== 201) throw new Error(`admin setup failed: ${r.status} ${r.text}`);
    adminCookie = r.cookie;
    return adminCookie;
  }

  async function api(p, { method = "GET", body, auth = false, member, headers = {}, appHeader = true } = {}) {
    const h = { "Content-Type": "application/json", ...(appHeader ? { "x-pif-app": "1" } : {}), ...headers };
    if (auth) h.Cookie = await ensureAdmin();
    if (member) h.Cookie = member;
    const res = await fetch(base + p, { method, headers: h, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    const set = res.headers.get("set-cookie")?.match(/pif_session=([^;]*)/);
    return { status: res.status, body: json, text, cookie: set && set[1] ? `pif_session=${set[1]}` : null };
  }

  // Admin adds a member; the member accepts the invite. Returns { id, cookie }.
  async function createMember(name, { canTrade = false, isAdmin = false, email = `${name.toLowerCase()}@test.edu`, password = "member-password-1" } = {}) {
    const r = await api("/api/members", { method: "POST", auth: true, body: { name, email, canTrade, isAdmin } });
    if (r.status !== 201) throw new Error(`create member failed: ${r.status} ${r.text}`);
    const acc = await api(`/api/auth/invite/${r.body.inviteToken}`, { method: "POST", body: { password } });
    if (acc.status !== 200) throw new Error(`accept invite failed: ${acc.status} ${acc.text}`);
    return { id: r.body.member.id, cookie: acc.cookie, email, password };
  }

  return {
    base,
    api,
    createMember,
    ensureAdmin,
    log: () => log,
    dir,
    dbPath: path.join(dir, "test.db"),
    // Run SQL (positional ?) against the database this server uses: the shared Postgres database through adb
    // when the suite runs on Postgres, otherwise the server's SQLite file. dbRun returns { lastInsertRowid }.
    async dbRun(sql, args = []) {
      if (process.env.DB_DRIVER === "postgres") return require("../lib/db").run(sql, args);
      if (child.exitCode === null && child.connected) return viaServer("run", sql, args);
      const Database = require("libsql");
      const conn = new Database(path.join(dir, "test.db"));
      try { return conn.prepare(sql).run(...args); } finally { conn.close(); }
    },
    async dbOne(sql, args = []) {
      if (process.env.DB_DRIVER === "postgres") return require("../lib/db").one(sql, args);
      if (child.exitCode === null && child.connected) return (await viaServer("one", sql, args)) || null;
      const Database = require("libsql");
      const conn = new Database(path.join(dir, "test.db"));
      try { return conn.prepare(sql).get(...args) || null; } finally { conn.close(); }
    },
    async stop({ keep = false } = {}) {
      child.kill();
      await new Promise((r) => child.once("exit", r));
      if (!keep) fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// On Postgres (the suite runner sets PG_SUITE_TEMPLATE), a clone of the migrated template to run a server
// against an empty database. Returns { url, drop } or null on SQLite.
async function freshPgDatabase() {
  if (process.env.DB_DRIVER !== "postgres" || !process.env.PG_SUITE_TEMPLATE) return null;
  const pg = require("pg");
  const u = new URL(process.env.DATABASE_URL);
  const name = `pif_t_fresh_${process.pid}_${Math.floor(Math.random() * 1e6)}`;
  const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
  admin.on("error", () => {});
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name} TEMPLATE ${process.env.PG_SUITE_TEMPLATE}`);
  u.pathname = `/${name}`;
  return { url: u.toString(), drop: async () => { await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {}); await admin.end(); }, client: () => new pg.Client({ connectionString: u.toString() }) };
}

module.exports = { freshPgDatabase, startServer, PASSWORD, ADMIN_PASSWORD };
