// Accounts and permissions. Each member signs in with email + password; the session is an
// HttpOnly cookie (the token is never readable by page scripts, and it rides along on the live
// update stream). What someone may do comes from their account:
//   signed in  → personal notes, chat, pitches, theses, watchlist, votes, paper trading, AI tools
//   canTrade   → the real fund: positions, transactions, cash, dividends
//   canUseAi   → AI features and research agents (granted by an admin; admins always have it)
//   isAdmin    → members, fund settings, paper seasons
// EDIT_PASSWORD only unlocks creating the very first admin account (see routes/auth.js).
const crypto = require("crypto");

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
function createSession(memberId) {
  const db = require("../db");
  const token = crypto.randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  db.prepare("INSERT INTO member_sessions (token, memberId, expiresAt, lastUsedAt) VALUES (?, ?, ?, ?)").run(sha256(token), memberId, expires, new Date().toISOString());
  return token;
}

function endSession(req) {
  const token = readCookie(req, SESSION_COOKIE);
  if (token) require("../db").prepare("DELETE FROM member_sessions WHERE token = ?").run(sha256(token));
}

const publicMember = (m) => (m ? { id: m.id, name: m.name, email: m.email || null, title: m.role || "", isAdmin: !!m.isAdmin, canTrade: !!m.canTrade, canUseAi: !!(m.canUseAi || m.isAdmin) } : null);

// The signed-in member for this request (or null). Sessions slide: each use (at most once a
// minute) pushes expiry out another 30 days.
function memberFromRequest(req) {
  if (req._member !== undefined) return req._member;
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return (req._member = null);
  const db = require("../db");
  const row = db.prepare(`
    SELECT m.*, s.token AS sessionHash, s.expiresAt, s.lastUsedAt FROM member_sessions s JOIN members m ON m.id = s.memberId
    WHERE s.token = ? AND m.active = 1
  `).get(sha256(token));
  if (!row || (row.expiresAt && row.expiresAt < new Date().toISOString())) return (req._member = null);
  if (!row.lastUsedAt || Date.now() - Date.parse(row.lastUsedAt) > 60e3) {
    const now = new Date().toISOString();
    db.prepare("UPDATE member_sessions SET lastUsedAt = ?, expiresAt = ? WHERE token = ?").run(now, new Date(Date.now() + SESSION_DAYS * 864e5).toISOString(), row.sessionHash);
    db.prepare("UPDATE members SET lastSeenAt = ? WHERE id = ?").run(now, row.id);
  }
  return (req._member = publicMember(row));
}

function attach(req) {
  req.member = memberFromRequest(req);
  return req.member;
}

function optionalMember(req, res, next) { attach(req); next(); }

// ---- Public read-only mode (PUBLIC_READ_ONLY=1) ----
// Lets signed-out visitors read every page: GET requests that would answer "Sign in" run as a
// guest with no rights instead. Anything that changes data (POST/PUT/PATCH/DELETE) still needs a
// real sign-in, admin pages stay admin-only, and no OpenAI call may start while serving a guest
// (lib/sources/openai.js checks guestRequest()). The fund's chat, personal notes/prefs/alerts,
// the activity log and the account endpoints stay members-only. Unset the variable to turn it off.
const { AsyncLocalStorage } = require("async_hooks");
const guestStore = new AsyncLocalStorage();
const publicReadOnly = () => /^(1|true|on|yes)$/i.test(String(process.env.PUBLIC_READ_ONLY || "").trim());
const GUEST = Object.freeze({ id: 0, name: "Guest", email: null, title: "", isAdmin: false, canTrade: false, canUseAi: false, isGuest: true });
const GUEST_PRIVATE = /^\/(chat|notes|prefs|notifications|my-alerts|activity|auth)(\/|$)/;
function guestRequest() { return guestStore.getStore() === true; }
// True (and req.member set to the guest) when this signed-out request may go through as a guest.
function guestPass(req, res, next) {
  if (req.member || !publicReadOnly() || !["GET", "HEAD"].includes(req.method) || GUEST_PRIVATE.test(req.path)) return false;
  req.member = GUEST;
  res.set("x-pif-guest", "1");
  guestStore.run(true, next);
  return true;
}

function requireSignedIn(req, res, next) {
  if (!attach(req) && guestPass(req, res, next)) return;
  if (!req.member) return res.status(401).json({ error: "Sign in to do this.", code: "signin_required" });
  next();
}

function requireTrader(req, res, next) {
  if (!attach(req) && guestPass(req, res, next)) return;
  if (!req.member) return res.status(401).json({ error: "Sign in to do this.", code: "signin_required" });
  if (!req.member.canTrade) return res.status(403).json({ error: "Only portfolio managers can change the fund's holdings, trades and cash.", code: "trader_required" });
  next();
}

const AI_PER_HOUR = () => Math.max(1, parseInt(process.env.AI_RATE_PER_HOUR, 10) || 60);
function requireAi(req, res, next) {
  if (!attach(req) && guestPass(req, res, next)) return;
  if (!req.member) return res.status(401).json({ error: "Sign in to do this.", code: "signin_required" });
  if (!(req.member.canUseAi || req.member.isAdmin)) return res.status(403).json({ error: "AI features are turned on per member by an admin. Ask an admin for access in Settings.", code: "ai_required" });
  // Anything that starts an AI run (POST) is capped per member per hour, on top of the fund-wide
  // spending cap, so one runaway page or script can't use up everyone's budget.
  if (req.method !== "GET" && !require("./rateLimit").consume(`ai|${req.member.id}`, AI_PER_HOUR(), 60 * 60 * 1000)) {
    return res.status(429).json({ error: "You've used a lot of AI requests this hour. Try again a little later.", code: "ai_rate_limited" });
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!attach(req)) return res.status(401).json({ error: "Sign in to do this.", code: "signin_required" });
  if (!req.member.isAdmin) return res.status(403).json({ error: "Only admins can do this.", code: "admin_required" });
  next();
}

// Cookies ride along on cross-site requests too, so state-changing API calls must carry a
// header that a plain cross-site form or image can't send. The app's api() always adds it.
function requireAppHeader(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method) || req.get("x-pif-app") === "1") return next();
  res.status(403).json({ error: "Missing app header.", code: "csrf" });
}

// Record who changed what (real-fund changes, member administration).
function logActivity(req, action, detail = {}) {
  const db = require("../db");
  db.prepare("INSERT INTO activity_log (memberId, memberName, action, detail) VALUES (?, ?, ?, ?)")
    .run(req.member?.id ?? null, req.member?.name || "", action, JSON.stringify(detail));
}

module.exports = {
  EDIT_PASSWORD, SESSION_COOKIE, safeEqual, sha256, hashSecret, verifySecret, hashSecretAsync, verifySecretAsync, readCookie,
  setSessionCookie, clearSessionCookie, createSession, endSession, publicMember,
  memberFromRequest, optionalMember, publicReadOnly, guestRequest, requireSignedIn, requireTrader, requireAi, requireAdmin, requireAppHeader, logActivity,
};
