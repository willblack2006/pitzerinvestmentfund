const express = require("express");
const crypto = require("crypto");
const adb = require("../lib/db");
const { sqlNow } = require("../lib/db/time");
const {
  EDIT_PASSWORD, safeEqual, sha256, hashSecretAsync, verifySecretAsync, setSessionCookie, clearSessionCookie,
  createSession, endSession, publicMember, optionalMember, requireSignedIn, requireAdmin, logActivity,
} = require("../middleware/auth");
const { loginLimiter } = require("../middleware/rateLimit");

const router = express.Router();

const MIN_PASSWORD = 10;
const normEmail = (e) => String(e || "").trim().toLowerCase();
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const passwordProblem = (p) => (typeof p !== "string" || p.length < MIN_PASSWORD ? `Password must be at least ${MIN_PASSWORD} characters.` : p.length > 200 ? "Password is too long." : null);
const adminCount = async () => (await adb.one("SELECT COUNT(*) AS c FROM members WHERE isAdmin = 1 AND active = 1")).c;

// Who am I? Also tells a fresh install that the first admin still needs creating.
router.get("/auth/session", optionalMember, async (req, res) => {
  res.json({ aiConfigured: require("../lib/agents/aiOff").aiOn(), aiPaused: await require("../lib/llm/quota").paused().catch(() => false), member: req.member, prefs: req.member ? await require("../lib/prefs").getPrefs(req.member.id) : {}, setupNeeded: (await adminCount()) === 0 });
});

// One-time bootstrap: create the first admin, proven by the server's EDIT_PASSWORD. Refused
// once any admin exists.
router.post("/auth/setup", loginLimiter("setup"), async (req, res) => {
  if ((await adminCount()) > 0) return res.status(409).json({ error: "The first admin already exists. Ask an admin for an invite." });
  // The built-in default password is public (it's in the source), so on a real deployment it
  // can't be what protects creating the first admin.
  if (process.env.EDIT_PASSWORD === undefined && (process.env.NODE_ENV === "production" || process.env.RENDER)) {
    return res.status(503).json({ error: "Set the EDIT_PASSWORD environment variable on the server, then restart, before creating the first admin." });
  }
  const { setupPassword, name, email, password } = req.body || {};
  if (typeof setupPassword !== "string" || !safeEqual(setupPassword, EDIT_PASSWORD)) {
    req.loginFailed();
    return res.status(401).json({ error: "Setup password is incorrect." });
  }
  const e = normEmail(email);
  if (!String(name || "").trim()) return res.status(400).json({ error: "Name is required." });
  if (!validEmail(e)) return res.status(400).json({ error: "Enter a valid email." });
  const problem = passwordProblem(password);
  if (problem) return res.status(400).json({ error: problem });
  req.loginSucceeded();
  // Hash first (it yields to other requests), then check and write with no gap in between.
  const pwHash = await hashSecretAsync(password);
  if ((await adminCount()) > 0) return res.status(409).json({ error: "The first admin already exists. Ask an admin for an invite." });
  const cleanName = String(name).trim().slice(0, 80);
  // Members from the old PIN system have no password; if the name or email matches one, that
  // row becomes the admin (keeping their votes and pitches) instead of clashing with it.
  const existing = await adb.many("SELECT * FROM members WHERE lower(name) = lower(?) OR lower(email) = ?", [cleanName, e]);
  if (existing.some((m) => m.passwordHash)) return res.status(409).json({ error: "An account with that name or email already exists. Sign in instead." });
  if (existing.length > 1) return res.status(409).json({ error: "That name and that email belong to two different old members. Use a different name or email." });
  let id;
  try {
    if (existing.length === 1) {
      id = existing[0].id;
      await adb.run("UPDATE members SET name = ?, role = 'Admin', email = ?, passwordHash = ?, isAdmin = 1, canTrade = 1, active = 1 WHERE id = ?", [cleanName, e, pwHash, id]);
    } else {
      id = (await adb.one("INSERT INTO members (name, role, pinHash, email, passwordHash, isAdmin, canTrade) VALUES (?, ?, '', ?, ?, 1, 1) RETURNING id", [cleanName, "Admin", e, pwHash])).id;
    }
  } catch (err) {
    console.error("[auth] first-admin setup failed:", err.message);
    if (String(err).includes("UNIQUE")) return res.status(409).json({ error: "A member with that name or email already exists." });
    return res.status(500).json({ error: `Couldn't create the account: ${err.message}` });
  }
  try {
    setSessionCookie(res, await createSession(Number(id)));
  } catch (err) {
    console.error("[auth] first-admin session failed:", err.message);
    return res.status(500).json({ error: `Your admin account was created, but signing you in failed (${err.message}). Try Sign in.` });
  }
  res.status(201).json({ member: publicMember(await adb.one("SELECT * FROM members WHERE id = ?", [id])) });
});

// Limited per IP and per email, so one account can't be guessed from many IPs either.
router.post("/auth/login", loginLimiter("login", (req) => normEmail(req.body?.email)), async (req, res) => {
  const e = normEmail(req.body?.email);
  const m = await adb.one("SELECT * FROM members WHERE email = ? AND active = 1", [e]);
  if (!m || !m.passwordHash || !await verifySecretAsync(req.body?.password, m.passwordHash)) {
    req.loginFailed();
    return res.status(401).json({ error: "Wrong email or password." });
  }
  req.loginSucceeded();
  setSessionCookie(res, await createSession(m.id));
  res.json({ member: publicMember(m) });
});

router.post("/auth/logout", async (req, res) => {
  await endSession(req);
  clearSessionCookie(res);
  res.status(204).end();
});

router.post("/auth/logout-all", requireSignedIn, async (req, res) => {
  await adb.run("DELETE FROM member_sessions WHERE memberId = ?", [req.member.id]);
  clearSessionCookie(res);
  res.status(204).end();
});

router.post("/auth/password", requireSignedIn, loginLimiter("password", (req) => String(req.member?.id || "")), async (req, res) => {
  const m = await adb.one("SELECT * FROM members WHERE id = ?", [req.member.id]);
  if (!await verifySecretAsync(req.body?.currentPassword, m.passwordHash)) {
    req.loginFailed();
    return res.status(401).json({ error: "Current password is incorrect." });
  }
  const problem = passwordProblem(req.body?.newPassword);
  if (problem) return res.status(400).json({ error: problem });
  req.loginSucceeded();
  await adb.run("UPDATE members SET passwordHash = ? WHERE id = ?", [await hashSecretAsync(req.body.newPassword), m.id]);
  // Changing a password signs out every other device.
  await adb.run("DELETE FROM member_sessions WHERE memberId = ?", [m.id]);
  setSessionCookie(res, await createSession(m.id));
  res.status(204).end();
});

// ---- Invite links (new accounts and password resets) ----

const INVITE_DAYS = 7;

// Creates a one-time link for a member; returns the raw token (only its hash is stored).
async function createInvite(memberId, createdBy) {
  const token = crypto.randomBytes(24).toString("base64url");
  await adb.run("DELETE FROM invites WHERE memberId = ? AND usedAt IS NULL", [memberId]); // newest link wins
  await adb.run("INSERT INTO invites (tokenHash, memberId, createdBy, expiresAt) VALUES (?, ?, ?, ?)", [sha256(token), memberId, createdBy ?? null, new Date(Date.now() + INVITE_DAYS * 864e5).toISOString()]);
  return token;
}

async function openInvite(token) {
  const inv = await adb.one("SELECT * FROM invites WHERE tokenHash = ?", [sha256(token || "")]);
  if (!inv || inv.usedAt || inv.expiresAt < new Date().toISOString()) return null;
  const m = await adb.one("SELECT * FROM members WHERE id = ? AND active = 1", [inv.memberId]);
  return m ? { inv, m } : null;
}

router.get("/auth/invite/:token", async (req, res) => {
  const found = await openInvite(req.params.token);
  if (!found) return res.status(404).json({ error: "This link has expired or was already used. Ask an admin for a new one." });
  res.json({ name: found.m.name, email: found.m.email, hasPassword: !!found.m.passwordHash });
});

router.post("/auth/invite/:token", loginLimiter("invite"), async (req, res) => {
  const found = await openInvite(req.params.token);
  if (!found) { req.loginFailed(); return res.status(404).json({ error: "This link has expired or was already used. Ask an admin for a new one." }); }
  const problem = passwordProblem(req.body?.password);
  if (problem) return res.status(400).json({ error: problem });
  const pwHash = await hashSecretAsync(req.body.password);
  if (!(await openInvite(req.params.token))) return res.status(404).json({ error: "This link has expired or was already used. Ask an admin for a new one." }); // used while hashing
  req.loginSucceeded();
  await adb.run("UPDATE members SET passwordHash = ? WHERE id = ?", [pwHash, found.m.id]);
  await adb.run("UPDATE invites SET usedAt = ? WHERE tokenHash = ?", [sqlNow(), found.inv.tokenHash]);
  await adb.run("DELETE FROM member_sessions WHERE memberId = ?", [found.m.id]); // a reset signs out old devices
  setSessionCookie(res, await createSession(found.m.id));
  res.json({ member: publicMember(found.m) });
});

// ---- Club sign-up link ----

const JOIN_DAYS = [7, 30, 90];
const liveJoinLink = async () => await adb.one("SELECT * FROM join_links WHERE revokedAt IS NULL AND expiresAt > ? ORDER BY createdAt DESC LIMIT 1", [new Date().toISOString()]);
// Only a sha256 of the link is stored, so the token is shown once, when the link is made (`token` param).
const joinView = (l, token) => (l ? { ...(token ? { token } : {}), expiresAt: l.expiresAt, uses: l.uses, maxUses: l.maxUses ?? null, createdAt: l.createdAt } : null);
const DEFAULT_JOIN_MAX_USES = 30;

router.get("/auth/join-link", requireAdmin, async (req, res) => res.json({ link: joinView(await liveJoinLink()) }));

// Make a new link (the old one stops working).
router.post("/auth/join-link", requireAdmin, async (req, res) => {
  const days = JOIN_DAYS.includes(Number(req.body?.days)) ? Number(req.body.days) : 30;
  await adb.run("UPDATE join_links SET revokedAt = ? WHERE revokedAt IS NULL", [sqlNow()]);
  const token = crypto.randomBytes(18).toString("base64url");
  // maxUses: omitted = 30, 0 or "" = unlimited, otherwise 1-1000.
  const raw = req.body?.maxUses;
  const maxUses = raw === undefined || raw === null ? DEFAULT_JOIN_MAX_USES : Number(raw) === 0 || raw === "" ? null : Math.min(1000, Math.max(1, Math.floor(Number(raw)) || DEFAULT_JOIN_MAX_USES));
  await adb.run("INSERT INTO join_links (token, createdBy, expiresAt, maxUses) VALUES (?, ?, ?, ?)", [sha256(token), req.member.id, new Date(Date.now() + days * 864e5).toISOString(), maxUses]);
  await logActivity(req, "joinLink.create", { days, maxUses });
  res.status(201).json({ link: joinView(await liveJoinLink(), token) });
});

router.delete("/auth/join-link", requireAdmin, async (req, res) => {
  await adb.run("UPDATE join_links SET revokedAt = ? WHERE revokedAt IS NULL", [sqlNow()]);
  await logActivity(req, "joinLink.revoke", {});
  res.status(204).end();
});

const openJoin = async (token) => {
  const l = await liveJoinLink();
  if (!l || typeof token !== "string" || !safeEqual(sha256(token), l.token)) return null;
  return l.maxUses != null && l.uses >= l.maxUses ? null : l;
};
const JOIN_DEAD = "This sign-up link has expired or been turned off. Ask an admin for the new one.";

router.get("/auth/join/:token", async (req, res) => {
  if (!(await openJoin(req.params.token))) return res.status(404).json({ error: JOIN_DEAD });
  res.json({ ok: true });
});

// Anyone with the link creates their own account. Everyone starts as an Analyst (no trading,
// no admin); admins give out other roles in Settings.
router.post("/auth/join/:token", loginLimiter("join"), async (req, res) => {
  const link = await openJoin(req.params.token);
  if (!link) { req.loginFailed(); return res.status(404).json({ error: JOIN_DEAD }); }
  const { name, email, password } = req.body || {};
  const cleanName = String(name || "").trim().replace(/\s+/g, " ").slice(0, 80);
  const e = normEmail(email);
  if (cleanName.length < 2) return res.status(400).json({ error: "Enter your name as you'd like the club to see it." });
  if (!validEmail(e)) return res.status(400).json({ error: "Enter a valid email." });
  const problem = passwordProblem(password);
  if (problem) return res.status(400).json({ error: problem });
  const pwHash = await hashSecretAsync(password); // before the lookups, so check and write stay together
  const byEmail = await adb.one("SELECT * FROM members WHERE lower(email) = ?", [e]);
  if (byEmail) return res.status(409).json({ error: byEmail.passwordHash ? "That email already has an account. Use Sign in (or ask an admin for a password reset link)." : "An admin already added that email. Use the personal link they sent you, or ask them for a new one." });
  const byName = await adb.one("SELECT * FROM members WHERE lower(name) = lower(?)", [cleanName]);
  // An old PIN-era member with no email or password is taken over; anyone else keeps their name.
  if (byName && (byName.passwordHash || byName.email)) return res.status(409).json({ error: `Someone in the club already goes by "${cleanName}". Add your last initial or full last name.` });
  // Claim a use first so a capped link can't be over-used by parallel requests.
  const claimed = await adb.run("UPDATE join_links SET uses = uses + 1 WHERE token = ? AND (maxUses IS NULL OR uses < maxUses)", [link.token]);
  if (!claimed.changes) { req.loginFailed(); return res.status(404).json({ error: JOIN_DEAD }); }
  req.loginSucceeded();
  let id;
  if (byName) {
    id = byName.id;
    // Taking over an old row must not inherit its access: same flags as a brand-new joiner.
    await adb.run("UPDATE members SET name = ?, email = ?, passwordHash = ?, role = 'Analyst', active = 1, isAdmin = 0, canTrade = 0, canUseAi = 0 WHERE id = ?", [cleanName, e, pwHash, id]);
    await adb.run("DELETE FROM member_sessions WHERE memberId = ?", [id]);
  } else {
    id = Number((await adb.one("INSERT INTO members (name, role, pinHash, email, passwordHash, isAdmin, canTrade) VALUES (?, 'Analyst', '', ?, ?, 0, 0) RETURNING id", [cleanName, e, pwHash])).id);
  }
  const m = await adb.one("SELECT * FROM members WHERE id = ?", [id]);
  await logActivity({ member: m }, "member.join", { id, name: cleanName });
  const admins = (await adb.many("SELECT id FROM members WHERE isAdmin = 1 AND active = 1")).map((a) => a.id);
  await require("../lib/notify").notify(admins, { type: "memberJoined", title: `${cleanName} joined with the sign-up link`, body: "They start as an Analyst. Change their title or access in Settings.", link: "#/settings" });
  setSessionCookie(res, await createSession(id));
  res.status(201).json({ member: publicMember(m) });
});

module.exports = router;
module.exports.createInvite = createInvite;
module.exports.MIN_PASSWORD = MIN_PASSWORD;
