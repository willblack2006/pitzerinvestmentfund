// Accounts and permissions. Each member signs in with email + password; the session is an
// HttpOnly cookie (the token is never readable by page scripts, and it rides along on the live
// update stream). What someone may do comes from their account:
//   signed in  → personal notes, chat, pitches, theses, watchlist, votes, paper trading, AI tools
//   canTrade   → the real fund: positions, transactions, cash, dividends
//   canUseAi   → AI features and research agents (granted by an admin; admins always have it)
//   isAdmin    → members, fund settings, paper seasons
// EDIT_PASSWORD only unlocks creating the very first admin account (see routes/auth.js).
const crypto = require("crypto");
const adb = require("../lib/db");

const EDIT_PASSWORD = process.env.EDIT_PASSWORD || "pitzerfund";
if (!process.env.EDIT_PASSWORD) {
  console.warn("[security] EDIT_PASSWORD is not set — using the default. Set it before sharing the app.");
}

const SESSION_COOKIE = "pif_session";
const SESSION_DAYS = 30;

function safeEqual(a, b) {
  const ba = Buffer.from(String(a)), bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

// Passwords (and the retired PINs) are hashed with scrypt + a per-member salt.
function hashSecret(secret) {
  const salt = crypto.randomBytes(16).toString("hex");
  return `${salt}:${crypto.scryptSync(String(secret), salt, 32).toString("hex")}`;
}
function verifySecret(secret, stored) {
  const [salt, hash] = String(stored || "").split(":");
  if (!salt || !hash) return false;
  return safeEqual(crypto.scryptSync(String(secret), salt, 32).toString("hex"), hash);
}

// Async versions for request handlers: scrypt is deliberately slow (tens of milliseconds), and
// the sync calls above hold up every other member's request while they run.
const scryptAsync = (secret, salt) => new Promise((resolve, reject) => crypto.scrypt(String(secret), salt, 32, (err, key) => (err ? reject(err) : resolve(key.toString("hex")))));
async function hashSecretAsync(secret) {
  const salt = crypto.randomBytes(16).toString("hex");
  return `${salt}:${await scryptAsync(secret, salt)}`;
}
async function verifySecretAsync(secret, stored) {
  const [salt, hash] = String(stored || "").split(":");
  if (!salt || !hash) return false;
  return safeEqual(await scryptAsync(secret, salt), hash);
}

function readCookie(req, name) {
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

const isProd = () => process.env.NODE_ENV === "production" || !!process.env.RENDER;

function setSessionCookie(res, token) {
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${isProd() ? "; Secure" : ""}`);
}
function clearSessionCookie(res) {
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isProd() ? "; Secure" : ""}`);
}

// New session for a member: returns the raw token (only its hash is stored).
async function createSession(memberId) {
  const token = crypto.randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await adb.run("INSERT INTO member_sessions (token, memberId, expiresAt, lastUsedAt) VALUES (?, ?, ?, ?)", [sha256(token), memberId, expires, new Date().toISOString()]);
  return token;
}

async function endSession(req) {
  const token = readCookie(req, SESSION_COOKIE);
  if (token) await adb.run("DELETE FROM member_sessions WHERE token = ?", [sha256(token)]);
}

const publicMember = (m) => (m ? { id: m.id, name: m.name, email: m.email || null, title: m.role || "", isAdmin: !!m.isAdmin, canTrade: !!m.canTrade, canUseAi: !!(m.canUseAi || m.isAdmin), createdAt: m.createdAt || null } : null);

// The signed-in member for this request (or null). Sessions slide: each use (at most once a
// minute) pushes expiry out another 30 days.
async function memberFromRequest(req) {
  if (req._member !== undefined) return req._member;
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return (req._member = null);
  const row = await adb.one(`
    SELECT m.*, s.token AS sessionHash, s.expiresAt, s.lastUsedAt FROM member_sessions s JOIN members m ON m.id = s.memberId
    WHERE s.token = ? AND m.active = 1
  `, [sha256(token)]);
  if (!row || (row.expiresAt && row.expiresAt < new Date().toISOString())) return (req._member = null);
  if (!row.lastUsedAt || Date.now() - Date.parse(row.lastUsedAt) > 60e3) {
    const now = new Date().toISOString();
    await adb.run("UPDATE member_sessions SET lastUsedAt = ?, expiresAt = ? WHERE token = ?", [now, new Date(Date.now() + SESSION_DAYS * 864e5).toISOString(), row.sessionHash]);
    await adb.run("UPDATE members SET lastSeenAt = ? WHERE id = ?", [now, row.id]);
  }
  return (req._member = publicMember(row));
}

async function attach(req) {
  req.member = await memberFromRequest(req);
  return req.member;
}

async function optionalMember(req, res, next) { await attach(req); next(); }

async function requireSignedIn(req, res, next) {
  if (!(await attach(req))) return res.status(401).json({ error: "Sign in to do this.", code: "signin_required" });
  next();
}

async function requireTrader(req, res, next) {
  if (!(await attach(req))) return res.status(401).json({ error: "Sign in to do this.", code: "signin_required" });
  if (!req.member.canTrade) return res.status(403).json({ error: "Only portfolio managers can change the fund's holdings, trades and cash.", code: "trader_required" });
  next();
}

const AI_PER_HOUR = () => Math.max(1, parseInt(process.env.AI_RATE_PER_HOUR, 10) || 60);
async function requireAi(req, res, next) {
  if (!(await attach(req))) return res.status(401).json({ error: "Sign in to do this.", code: "signin_required" });
  if (!(req.member.canUseAi || req.member.isAdmin)) return res.status(403).json({ error: "AI features are turned on per member by an admin. Ask an admin for access in Settings.", code: "ai_required" });
  // Anything that starts an AI run (POST) is capped per member per hour, on top of the fund-wide
  // spending cap, so one runaway page or script can't use up everyone's budget.
  if (req.method !== "GET" && !require("./rateLimit").consume(`ai|${req.member.id}`, AI_PER_HOUR(), 60 * 60 * 1000)) {
    return res.status(429).json({ error: "You've used a lot of AI requests this hour. Try again a little later.", code: "ai_rate_limited" });
  }
  next();
}

async function requireAdmin(req, res, next) {
  if (!(await attach(req))) return res.status(401).json({ error: "Sign in to do this.", code: "signin_required" });
  if (!req.member.isAdmin) return res.status(403).json({ error: "Only admins can do this.", code: "admin_required" });
  next();
}

// Cookies ride along on cross-site requests too, so state-changing API calls must carry a
// header that a plain cross-site form or image can't send. The app's api() always adds it.
function requireAppHeader(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method) || req.get("x-pif-app") === "1") return next();
  res.status(403).json({ error: "Missing app header.", code: "csrf" });
}

// Deny by default for the whole /api tree (mounted in server.js before any router). Only the
// sign-in flow is open to visitors; every other route needs a signed-in member. The server's own
// agent tools call back over loopback with INTERNAL_TOKEN (random per process, never sent out).
const PUBLIC_API = [
  { method: "GET", re: /^\/auth\/session$/ },
  { method: "POST", re: /^\/auth\/(setup|login|logout)$/ },
  { method: "GET", re: /^\/auth\/(invite|join)\/[^/]+$/ },
  { method: "POST", re: /^\/auth\/(invite|join)\/[^/]+$/ },
  // Member's subscribable calendar (CAL3): the unguessable token in the path is the credential.
  { method: "GET", re: /^\/calendar\/feed\/[A-Za-z0-9_-]{32,64}\.ics$/ },
];
const INTERNAL_TOKEN = crypto.randomBytes(24).toString("hex");
async function requireMemberForApi(req, res, next) {
  if (PUBLIC_API.some((r) => r.method === req.method && r.re.test(req.path))) return next();
  const t = req.get("x-pif-internal");
  if (t && safeEqual(t, INTERNAL_TOKEN) && ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress)) return next();
  if (!(await attach(req))) return res.status(401).json({ error: "Sign in to see this.", code: "signin" });
  next();
}

// Record who changed what (real-fund changes, member administration).
async function logActivity(req, action, detail = {}) {
  await adb.run("INSERT INTO activity_log (memberId, memberName, action, detail) VALUES (?, ?, ?, ?)",
    [req.member?.id ?? null, req.member?.name || "", action, JSON.stringify(detail)]);
}

module.exports = {
  EDIT_PASSWORD, SESSION_COOKIE, safeEqual, sha256, hashSecret, verifySecret, hashSecretAsync, verifySecretAsync, readCookie,
  setSessionCookie, clearSessionCookie, createSession, endSession, publicMember,
  memberFromRequest, optionalMember, requireSignedIn, requireTrader, requireAi, requireAdmin, requireAppHeader, requireMemberForApi, PUBLIC_API, INTERNAL_TOKEN, logActivity,
};
