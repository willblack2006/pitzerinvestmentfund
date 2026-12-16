// After a decision: the exit conditions a pitch writes down become tripwires, and the pitch page
// shows how the call is going against what was promised. Pure helpers plus one seeding function.
const adb = require("./db");

const addMonths = (iso, m) => new Date(new Date(iso).getTime() + m * 30 * 864e5).toISOString().slice(0, 10);

// The tripwires an executed buy/add should leave behind (not for trims and sells).
function tripwiresFor(p) {
  if (!["buy", "add"].includes(p.direction)) return [];
  const out = [];
  if (p.killCriteria?.trim()) out.push({ kind: "custom", note: `Kill criteria: ${p.killCriteria.trim().slice(0, 270)}` });
  if (p.bearPrice > 0) out.push({ kind: "price_below", value: p.bearPrice, note: `Bear-case price from pitch #${p.id}` });
  if (p.horizonMonths > 0) out.push({ kind: "review_by", dueDate: addMonths(p.createdAt, p.horizonMonths), note: `Horizon of pitch #${p.id}: did the thesis play out?` });
  return out;
}

// Everything an approved or executed buy/add leaves behind: the exit conditions above, the base-case target as an
// "above" line, and a review date (the horizon, or 90 days after seeding when no horizon was set).
function followThroughFor(p, now = new Date().toISOString().slice(0, 10)) {
  const out = tripwiresFor(p);
  if (!out.length && !["buy", "add"].includes(p.direction)) return out;
  if (p.basePrice > 0) out.push({ kind: "price_above", value: p.basePrice, note: `Base-case target from pitch #${p.id}` });
  if (!out.some((t) => t.kind === "review_by")) out.push({ kind: "review_by", dueDate: new Date(Date.parse(now) + 90 * 864e5).toISOString().slice(0, 10), note: `90-day review of pitch #${p.id}: did the thesis play out?` });
  return out;
}

// Idempotent: each wanted tripwire is added once (same kind, value, date and note is skipped), so approving and
// then executing, or re-approving, never duplicates. Returns how many were added.
async function seedTripwires(p) {
  const have = await adb.many("SELECT kind, value, dueDate, note FROM tripwires WHERE pitchId = ?", [p.id]);
  const same = (a, b) => a.kind === b.kind && (a.value ?? null) === (b.value ?? null) && (a.note || "") === (b.note || "");
  // A review_by of any date counts as the pitch's review date already (the +90 day default must not stack on a horizon one).
  let n = 0;
  for (const t of followThroughFor(p)) {
    if (have.some((h) => same(h, t) || (t.kind === "review_by" && h.kind === "review_by"))) continue;
    await adb.run("INSERT INTO tripwires (symbol, kind, value, dueDate, note, author, authorId, pitchId) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [p.symbol, t.kind, t.value ?? null, t.dueDate ?? null, t.note, p.author, p.authorId ?? null, p.id]);
    n++;
  }
  return n;
}

// How the call is going. `current` is the latest price (or null), `today` an ISO date.
function review(p, current, today, tripwires = []) {
  if (!["approved", "executed", "rejected"].includes(p.status) || !p.priceAtPitch) return null;
  const horizonDate = p.horizonMonths ? addMonths(p.createdAt, p.horizonMonths) : null;
  const daysLeft = horizonDate ? Math.round((Date.parse(horizonDate) - Date.parse(today)) / 864e5) : null;
  const up = p.direction === "buy" || p.direction === "add";
  const since = current ? current / p.priceAtPitch - 1 : null;
  // 100% = at the base target; negative = moving away from it.
  const progress = current && p.basePrice && p.basePrice !== p.priceAtPitch ? ((current - p.priceAtPitch) / (p.basePrice - p.priceAtPitch)) * 100 : null;
  const hit = current && p.basePrice ? (up ? current >= p.basePrice : current <= p.basePrice) : null;
  const elapsed = horizonDate && p.horizonMonths ? 1 - daysLeft / (p.horizonMonths * 30) : null;
  let state = "unknown";
  if (hit) state = "hit";
  else if (daysLeft !== null && daysLeft < 0) state = "missed";
  else if (progress !== null && elapsed !== null) state = progress >= elapsed * 100 * 0.6 ? "on_track" : "behind";
  return {
    horizonDate, daysLeft, sinceReturn: since, progressPct: progress, state,
    tripped: tripwires.filter((t) => t.status === "tripped").map((t) => t.note || t.kind),
  };
}

module.exports = { tripwiresFor, followThroughFor, seedTripwires, review };
