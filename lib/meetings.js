// Meetings (E4, FD-24): create a meeting, auto-build its agenda from what needs the club's attention,
// take minutes per item, record votes and decisions, assign action items. Reads existing tables
// (pitches, votes, positions, members); nothing here duplicates them. Agenda sources say honestly
// when one could not be loaded (no earnings key, valuation unavailable) instead of silently omitting it.
const adb = require("./db");
const { sqlNow } = require("./db/time");

const DAY = 864e5;
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "") && !Number.isNaN(Date.parse(`${s}T12:00:00Z`));
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const clip = (v, n) => String(v ?? "").trim().slice(0, n);

// Pure: turn the gathered facts into agenda items. Each has a ref_key so a rebuild adds only new ones.
function agendaItems({ pitches = [], earnings = [], breaches = [], openActions = [] }) {
  const items = [];
  for (const p of pitches) {
    items.push({ kind: "pitch", ref_key: `pitch:${p.id}`, pitch_id: p.id, symbol: p.symbol, title: `Vote: ${p.symbol} ${p.direction}${p.title ? ` — ${p.title}` : ""}`, detail: `Pitched by ${p.author || "unknown"}. Voting is open.` });
  }
  for (const e of earnings) {
    items.push({ kind: "earnings", ref_key: `earn:${e.symbol}:${e.date}`, symbol: e.symbol, title: `Earnings: ${e.symbol} on ${e.date}`, detail: e.hour ? `Reports ${e.hour === "bmo" ? "before the open" : e.hour === "amc" ? "after the close" : e.hour}.` : "Holding reports soon." });
  }
  for (const b of breaches) {
    items.push({ kind: "breach", ref_key: `breach:${b.rule}:${b.symbol || ""}`, symbol: b.symbol || "", title: `Policy breach: ${b.rule}`, detail: b.detail || "" });
  }
  for (const a of openActions) {
    items.push({ kind: "action", ref_key: `action:${a.id}`, title: `Open action: ${a.text}`, detail: `${a.assignee_name ? `Assigned to ${a.assignee_name}` : "Unassigned"}${a.due_date ? `, due ${a.due_date}` : ""}. From meeting ${a.meeting_date}.` });
  }
  return items;
}

// Gather live facts. deps lets tests pass fakes.
async function gather(date, deps = {}) {
  const notes = [];
  const pitches = await adb.many("SELECT id, symbol, direction, title, author FROM pitches WHERE status = 'voting' ORDER BY updatedAt DESC");
  const holdings = (await adb.many("SELECT symbol FROM positions WHERE shares > 0")).map((r) => r.symbol);
  let earnings = [];
  const finnhub = deps.finnhub || require("./sources/finnhub");
  if (!holdings.length) notes.push("No holdings, so no earnings to list.");
  else if (!finnhub.apiKey()) notes.push("Upcoming earnings are not listed: no Finnhub key is set.");
  else {
    try { earnings = (await finnhub.getEarningsCalendar(holdings, date, addDays(date, 14))).sort((a, b) => a.date.localeCompare(b.date)); }
    catch (e) { notes.push(`Upcoming earnings could not be loaded: ${e.message}`); }
  }
  let breaches = [];
  try {
    const alloc = await (deps.allocation || (() => require("./portfolio").allocation()))();
    breaches = (alloc.checks || []).filter((c) => c.level === "breach");
  } catch (e) { notes.push("Policy breaches could not be checked right now."); }
  const openActions = await adb.many(`SELECT a.id, a.meeting_id, a.text, a.assignee_name, a.due_date, m.meeting_date FROM meeting_actions a JOIN meetings m ON m.id = a.meeting_id WHERE a.status = 'open' ORDER BY a.due_date IS NULL, a.due_date, a.id`);
  return { pitches, earnings, breaches, openActions, notes };
}

async function addItems(meetingId, items) {
  const have = new Set((await adb.many("SELECT ref_key FROM meeting_items WHERE meeting_id = ?", [meetingId])).map((r) => r.ref_key));
  let order = Number((await adb.one("SELECT COALESCE(MAX(sort_order), 0) AS n FROM meeting_items WHERE meeting_id = ?", [meetingId]))?.n) || 0;
  let added = 0;
  for (const it of items) {
    if (have.has(it.ref_key)) continue;
    await adb.run("INSERT INTO meeting_items (meeting_id, kind, ref_key, pitch_id, symbol, title, detail, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [meetingId, it.kind, it.ref_key, it.pitch_id ?? null, it.symbol || "", clip(it.title, 300), clip(it.detail, 1000), ++order]);
    added++;
  }
  return added;
}

async function create({ title, date }, member, deps) {
  date = date || new Date().toISOString().slice(0, 10);
  if (!isDate(date)) throw Object.assign(new Error("Enter the meeting date as YYYY-MM-DD."), { status: 400 });
  const g = await gather(date, deps);
  const m = await adb.one("INSERT INTO meetings (title, meeting_date, agenda_notes, created_by_id, created_by) VALUES (?, ?, ?, ?, ?) RETURNING *",
    [clip(title, 200) || `Meeting ${date}`, date, JSON.stringify(g.notes), member.id, member.name]);
  await addItems(m.id, agendaItems(g));
  return get(m.id);
}

async function rebuild(id, deps) {
  const m = await adb.one("SELECT * FROM meetings WHERE id = ?", [id]);
  const g = await gather(m.meeting_date, deps);
  // An action from this very meeting is not "open from before".
  const added = await addItems(id, agendaItems({ ...g, openActions: g.openActions.filter((a) => a.meeting_id !== id) }));
  await adb.run("UPDATE meetings SET agenda_notes = ?, updated_at = ? WHERE id = ?", [JSON.stringify(g.notes), sqlNow(), id]);
  return { added, meeting: await get(id) };
}

async function liveTally(pitchId) {
  const rows = await adb.many("SELECT vote, COUNT(*) AS n FROM votes WHERE pitchId = ? GROUP BY vote", [pitchId]);
  const c = { yes: 0, no: 0, abstain: 0 };
  for (const r of rows) c[r.vote] = Number(r.n);
  return c;
}

async function get(id) {
  const m = await adb.one("SELECT * FROM meetings WHERE id = ?", [id]);
  if (!m) return null;
  const items = await adb.many("SELECT * FROM meeting_items WHERE meeting_id = ? ORDER BY sort_order, id", [id]);
  for (const it of items) {
    if (it.pitch_id) {
      const p = await adb.one("SELECT status FROM pitches WHERE id = ?", [it.pitch_id]);
      it.pitchStatus = p?.status || null;
      // The live count is only shown once voting is no longer blind (closed), to keep early votes from swaying later ones.
      it.liveVotes = p && p.status !== "voting" ? await liveTally(it.pitch_id) : null;
    }
  }
  const actions = await adb.many("SELECT * FROM meeting_actions WHERE meeting_id = ? ORDER BY status DESC, due_date IS NULL, due_date, id", [id]);
  let notes = [];
  try { notes = JSON.parse(m.agenda_notes || "[]"); } catch { /* none */ }
  return { ...m, agenda_notes: notes, items, actions };
}

const canEdit = (m, member) => !!member && (member.isAdmin || (m.created_by_id != null && m.created_by_id === member.id));

function intOrNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 999) throw Object.assign(new Error("Vote counts must be whole numbers from 0 to 999."), { status: 400 });
  return n;
}

async function updateItem(meetingId, itemId, b) {
  const it = await adb.one("SELECT * FROM meeting_items WHERE id = ? AND meeting_id = ?", [itemId, meetingId]);
  if (!it) throw Object.assign(new Error("Agenda item not found."), { status: 404 });
  const next = {
    minutes: b.minutes !== undefined ? clip(b.minutes, 8000) : it.minutes,
    decision: b.decision !== undefined ? clip(b.decision, 1000) : it.decision,
    vote_yes: b.vote_yes !== undefined ? intOrNull(b.vote_yes) : it.vote_yes,
    vote_no: b.vote_no !== undefined ? intOrNull(b.vote_no) : it.vote_no,
    vote_abstain: b.vote_abstain !== undefined ? intOrNull(b.vote_abstain) : it.vote_abstain,
  };
  // "Copy the pitch's vote": record the tally the system holds, only once the vote is closed.
  if (b.copyPitchVotes && it.pitch_id) {
    const p = await adb.one("SELECT status FROM pitches WHERE id = ?", [it.pitch_id]);
    if (!p || p.status === "voting") throw Object.assign(new Error("Voting is still open on this pitch, so its split is hidden. Close the vote first, or type the counts counted in the room."), { status: 409 });
    const c = await liveTally(it.pitch_id);
    next.vote_yes = c.yes; next.vote_no = c.no; next.vote_abstain = c.abstain;
  }
  await adb.run("UPDATE meeting_items SET minutes = ?, decision = ?, vote_yes = ?, vote_no = ?, vote_abstain = ? WHERE id = ?",
    [next.minutes, next.decision, next.vote_yes, next.vote_no, next.vote_abstain, itemId]);
  await adb.run("UPDATE meetings SET updated_at = ? WHERE id = ?", [sqlNow(), meetingId]);
}

async function addCustomItem(meetingId, b) {
  const title = clip(b.title, 300);
  if (!title) throw Object.assign(new Error("Give the item a title."), { status: 400 });
  const n = await addItems(meetingId, [{ kind: "custom", ref_key: `custom:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`, title, detail: clip(b.detail, 1000) }]);
  return n;
}

async function addAction(meetingId, b, member) {
  const text = clip(b.text, 500);
  if (!text) throw Object.assign(new Error("Describe the action."), { status: 400 });
  if (b.dueDate && !isDate(b.dueDate)) throw Object.assign(new Error("Enter the due date as YYYY-MM-DD."), { status: 400 });
  let assignee = null;
  if (b.assigneeId) {
    assignee = await adb.one("SELECT id, name FROM members WHERE id = ? AND active = 1", [Number(b.assigneeId)]);
    if (!assignee) throw Object.assign(new Error("That member isn't on the club roster."), { status: 400 });
  }
  const row = await adb.one("INSERT INTO meeting_actions (meeting_id, item_id, text, assignee_id, assignee_name, due_date, created_by) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *",
    [meetingId, b.itemId ? Number(b.itemId) : null, text, assignee?.id ?? null, assignee?.name || "", b.dueDate || null, member.name]);
  if (assignee && assignee.id !== member.id) {
    await require("./notify").notify([assignee.id], { type: "meetingAction", title: `Action item: ${text.slice(0, 80)}`, body: b.dueDate ? `Due ${b.dueDate}.` : "", link: `#/meetings/${meetingId}` }).catch(() => {});
  }
  return row;
}

module.exports = { agendaItems, gather, create, rebuild, get, canEdit, updateItem, addCustomItem, addAction, isDate, addDays, clip };
