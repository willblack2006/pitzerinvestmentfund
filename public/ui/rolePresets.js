// Role presets (SET2): each maps to the member flags the Settings table already has.
export const ROLE_PRESETS = {
  admin: { label: "Admin", title: "Admin", flags: { isAdmin: true, canTrade: true, canUseAi: true }, can: "Everything: manage members and fund settings, record real trades, use Ask PIF." },
  trader: { label: "Trader", title: "Portfolio manager", flags: { isAdmin: false, canTrade: true, canUseAi: true }, can: "Record real fund trades and cash changes, pitch, vote and use Ask PIF. Cannot manage members." },
  analyst: { label: "Analyst", title: "Analyst", flags: { isAdmin: false, canTrade: false, canUseAi: true }, can: "Research, write pitches, vote, comment and use Ask PIF. Cannot record real trades." },
  viewer: { label: "Viewer", title: "Viewer", flags: { isAdmin: false, canTrade: false, canUseAi: false }, can: "Read everything and vote. No AI use, no real trades, no admin." },
};

export function presetFlags(key) {
  const p = ROLE_PRESETS[key];
  return p ? { ...p.flags } : null;
}
// Which preset do these flags equal? null when it is a custom mix.
export function presetFor(flags) {
  const admin = !!flags.isAdmin;
  const ai = admin || !!flags.canUseAi;
  const trade = admin || !!flags.canTrade;
  for (const [k, p] of Object.entries(ROLE_PRESETS)) {
    if (p.flags.isAdmin === admin && p.flags.canTrade === trade && p.flags.canUseAi === ai) return k;
  }
  return null;
}
// Bulk invite: "Ana <ana@x.com>, bob@y.com; carol@z.org" -> [{name, email}] (deduped, invalid dropped into `bad`).
export function parseInviteList(text) {
  const out = [], bad = [], seen = new Set();
  for (const part of String(text || "").split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean)) {
    const m = /^(?:(.*?)\s*<([^>]+)>|(\S+@\S+))$/.exec(part);
    const email = (m?.[2] || m?.[3] || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { bad.push(part); continue; }
    if (seen.has(email)) continue;
    seen.add(email);
    const name = (m[1] || "").trim() || email.split("@")[0].replace(/[._-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    out.push({ name, email });
  }
  return { people: out, bad };
}
