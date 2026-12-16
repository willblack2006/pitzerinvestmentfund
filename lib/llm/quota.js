// AI out of credits (vendor billing/quota errors). One typed error with a plain message (never vendor text or URLs),
// and a circuit breaker kept in settings: on a quota error the provider is "tripped"; while tripped, every AI call and run
// refuses at once (AiQuotaError is a BudgetError, so runs end 'refused', not 'failed', and agents aren't blamed).
// An admin is told at most once a day. One real probe call every PROBE_EVERY_MS can un-trip it, and an admin can resume by hand.
const adb = require("../db");
const { BudgetError } = require("../agents/budget");

const MESSAGE = "AI is paused: the fund's AI credits have run out. An admin has been told.";
const PROBE_EVERY_MS = 3 * 3600e3;
const KEY = (provider) => `ai_quota_${provider}`;           // value: JSON { at, probeAt }
const NOTIFIED_KEY = "ai_quota_notified_day";
const PROVIDERS = ["openai", "anthropic"];

class AiQuotaError extends BudgetError {
  constructor() { super(MESSAGE, "ai_quota"); this.status = 503; this.name = "AiQuotaError"; }
}

// Vendor reply -> is this "out of credits"? Not rate limits (those retry) and not the monthly cap in our own budget.
function isQuotaFailure({ status = 0, code = "", type = "", message = "" } = {}) {
  const c = String(code).toLowerCase(), t = String(type).toLowerCase();
  if (["insufficient_quota", "billing_hard_limit_reached", "billing_not_active", "billing_error"].includes(c) || ["insufficient_quota", "billing_error"].includes(t)) return true;
  if (status === 402) return true;
  return /exceeded your current quota|insufficient[_ ](quota|funds|credit)|credit balance is too low|billing (hard )?limit|plans and billing/i.test(String(message));
}

// ---- state (settings rows, cached briefly so every call isn't a query) ----
let cache = { at: 0, byProvider: {} };
const CACHE_MS = 5000;
const invalidate = () => { cache = { at: 0, byProvider: {} }; };
async function load() {
  if (Date.now() - cache.at < CACHE_MS) return cache.byProvider;
  const out = {};
  for (const r of await adb.many("SELECT key, value FROM settings WHERE key LIKE 'ai_quota\\_%' ESCAPE '\\'")) {
    const p = r.key.slice("ai_quota_".length);
    if (!PROVIDERS.includes(p)) continue;
    try { out[p] = JSON.parse(r.value); } catch { out[p] = { at: new Date(0).toISOString() }; }
  }
  cache = { at: Date.now(), byProvider: out };
  return out;
}
const put = (key, value) => adb.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value]);

async function isTripped(provider = "openai") { return !!(await load())[provider]; }
// True when every configured provider is out of credits (nothing can answer), or when `provider` is named and tripped.
async function paused(provider = null) {
  const st = await load();
  if (provider) return !!st[provider];
  const configured = PROVIDERS.filter((p) => require("./providers").providers[p]?.configured());
  return configured.length > 0 && configured.every((p) => st[p]);
}
async function assertOpen(provider = "openai") { if (await isTripped(provider)) throw new AiQuotaError(); }

async function trip(provider = "openai", { now = Date.now() } = {}) {
  const st = await load();
  if (!st[provider]) await put(KEY(provider), JSON.stringify({ at: new Date(now).toISOString(), probeAt: new Date(now).toISOString() }));
  invalidate();
  await tellAdmins(now);
}
async function tellAdmins(now = Date.now()) {
  try {
    const day = new Date(now).toISOString().slice(0, 10);
    const last = (await adb.one("SELECT value FROM settings WHERE key = ?", [NOTIFIED_KEY]))?.value;
    if (last === day) return false;
    await put(NOTIFIED_KEY, day);
    await require("../adminAlert").notifyAdmins({ title: "AI credits have run out", body: "The AI provider refused a call because the account has no credits left. Ask PIF and the agents are paused until credits are added. Then press Resume on the AI spend page.", link: "#/ai-spend" });
    return true;
  } catch (err) { console.error("[ai-quota] admin notice failed:", err.message); return false; }
}
async function clear(provider = null) {
  for (const p of provider ? [provider] : PROVIDERS) await adb.run("DELETE FROM settings WHERE key = ?", [KEY(p)]);
  invalidate();
}
// A call that worked proves credits are back.
async function noteSuccess(provider = "openai") { if (await isTripped(provider)) await clear(provider); }

// The wrapper every vendor error goes through: returns an AiQuotaError (after tripping) or null when it isn't a quota failure.
async function fromVendor(provider, info) {
  if (!isQuotaFailure(info)) return null;
  await trip(provider).catch((err) => console.error("[ai-quota] trip failed:", err.message));
  return new AiQuotaError();
}

// At most one real call per PROBE_EVERY_MS while tripped. `force` is the admin's "check now". Returns "resumed" | "still_out" | "waiting" | "off".
async function probe({ now = Date.now(), force = false, call = null } = {}) {
  const st = await load();
  const tripped = PROVIDERS.filter((p) => st[p]);
  if (!tripped.length) return "off";
  let result = "waiting";
  for (const p of tripped) {
    const last = Date.parse(st[p].probeAt || st[p].at) || 0;
    if (!force && now - last < PROBE_EVERY_MS) continue;
    await put(KEY(p), JSON.stringify({ ...st[p], probeAt: new Date(now).toISOString() }));
    invalidate();
    try {
      await (call || defaultProbe)(p);
      await clear(p);
      result = "resumed";
    } catch (err) {
      if (result !== "resumed") result = "still_out";
      if (!(err instanceof AiQuotaError)) console.warn(`[ai-quota] probe for ${p} failed: ${String(err.message).slice(0, 120)}`);
    }
  }
  return result;
}
async function defaultProbe(provider) {
  const mod = require("./providers").providers[provider];
  if (!mod?.configured()) throw new Error("not configured");
  const model = provider === "openai" ? (process.env.OPENAI_MODEL || "gpt-6-luna") : "claude-haiku-5-5";
  await mod.complete({ model, system: "Reply with the word ok.", user: "ok", maxOutputTokens: 16, feature: "ai_quota_probe", _probe: true });
}

async function status() {
  const st = await load();
  return { paused: await paused(), providers: Object.fromEntries(PROVIDERS.filter((p) => st[p]).map((p) => [p, { since: st[p].at, lastProbe: st[p].probeAt || null }])) };
}

// Old stored run errors may hold the vendor's raw billing text (with its URL): show members the plain message instead.
const safeText = (msg) => (msg && isQuotaFailure({ message: String(msg) }) ? MESSAGE : msg);

module.exports = { safeText, AiQuotaError, MESSAGE, isQuotaFailure, fromVendor, assertOpen, isTripped, paused, trip, clear, probe, noteSuccess, status, tellAdmins, PROBE_EVERY_MS, _invalidate: invalidate };
