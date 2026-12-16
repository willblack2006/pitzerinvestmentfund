// "First week" card for new members on Today. Pure state (so it is unit-tested), stored in the `firstWeek` pref:
// { done: [stepKey], dismissed: bool }. The sector step completes by itself once a sector is picked.
export const WINDOW_DAYS = 14;
export const STEPS = [
  { key: "how", label: "Read how the fund works", href: "#/learn", hint: "Three short lessons in the Learn path." },
  { key: "top5", label: "Look at the top 5 holdings", href: "#/", hint: "Holdings, biggest first, with company names." },
  { key: "pitch", label: "Read the pitch guide", href: "#/learn", hint: "The pitch lesson shows what a good, checkable pitch looks like.", lesson: "pitch" },
  { key: "sector", label: "Pick your sector", href: "#/account", hint: "Account, My sector. It filters Coverage, Alerts and your check-in." },
  { key: "ask", label: "Ask PIF a question", href: null, ask: "Explain what this fund owns and why, in plain English.", hint: "Only when AI is on.", needsAi: true },
];

const parseUtc = (s) => Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(String(s)) ? String(s) : `${String(s).replace(" ", "T")}Z`);

// joinedAt: member.createdAt. prefs: member prefs. Returns { show, steps: [{...step, done}], doneCount, total, joinedDays, isNew }.
export function firstWeekState({ joinedAt, prefs = {}, aiOn = false, now = Date.now() }) {
  const fw = prefs.firstWeek || { done: [], dismissed: false };
  const done = new Set(fw.done || []);
  if ((prefs.mySectors || []).length) done.add("sector");
  const steps = STEPS.filter((s) => !s.needsAi || aiOn).map((s) => ({ ...s, done: done.has(s.key) }));
  const doneCount = steps.filter((s) => s.done).length;
  const t = parseUtc(joinedAt);
  const joinedDays = Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 864e5)) : null;
  const isNew = joinedDays != null && joinedDays < WINDOW_DAYS;
  const complete = doneCount === steps.length;
  return { show: !fw.dismissed && !complete && (isNew || joinedDays != null), steps, doneCount, total: steps.length, joinedDays, isNew, complete };
}

export const markDone = (fw, key) => ({ dismissed: !!fw?.dismissed, done: [...new Set([...(fw?.done || []), key])] });
