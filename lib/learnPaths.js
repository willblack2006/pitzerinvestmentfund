// FD-27 learning paths: ordered sequences over the lessons in public/learnContent.js, with each member's
// completions stored server-side (learn_path_progress) so an admin can see who has done what. Lesson ids must
// exist in learnContent.js (a test checks). The first incomplete lesson in a path is its "next" step.
const adb = require("./db");

const PATHS = [
  { id: "start", title: "Start here", summary: "From new member to first pitch.", lessons: ["fund", "company", "value", "risk", "paper", "pitch", "vote", "agents"] },
  { id: "valuation", title: "Valuation and risk", summary: "How to tell if a stock is cheap and what could go wrong.", lessons: ["company", "value", "risk", "pitch"] },
  { id: "first-pitch", title: "Your first pitch", summary: "Practice, write, and see how votes work.", lessons: ["paper", "pitch", "vote"] },
];
const ALL_LESSONS = [...new Set(PATHS.flatMap((p) => p.lessons))];

const pathById = (id) => PATHS.find((p) => p.id === id) || null;

function summarize(path, doneIds) {
  const done = new Set(doneIds);
  const next = path.lessons.find((l) => !done.has(l)) || null;
  return { id: path.id, title: path.title, summary: path.summary, lessons: path.lessons.map((id, i) => ({ id, order: i + 1, done: done.has(id) })), done: path.lessons.filter((l) => done.has(l)).length, total: path.lessons.length, next };
}

async function forMember(memberId) {
  const rows = await adb.many("SELECT path_id, lesson_id, completed_at FROM learn_path_progress WHERE member_id = ?", [memberId]);
  return PATHS.map((p) => ({ ...summarize(p, rows.filter((r) => r.path_id === p.id).map((r) => r.lesson_id)) }));
}

async function setDone(memberId, pathId, lessonId, done) {
  const p = pathById(pathId);
  if (!p) throw Object.assign(new Error("No such learning path."), { status: 404 });
  if (!p.lessons.includes(lessonId)) throw Object.assign(new Error("That lesson is not in this path."), { status: 400 });
  if (done) await adb.run("INSERT INTO learn_path_progress (member_id, path_id, lesson_id) VALUES (?, ?, ?) ON CONFLICT (member_id, path_id, lesson_id) DO NOTHING", [memberId, pathId, lessonId]);
  else await adb.run("DELETE FROM learn_path_progress WHERE member_id = ? AND path_id = ? AND lesson_id = ?", [memberId, pathId, lessonId]);
}

// Admin view: every active member against every path.
async function allMembers() {
  const members = await adb.many("SELECT id, name FROM members ORDER BY name");
  const rows = await adb.many("SELECT member_id, path_id, lesson_id FROM learn_path_progress");
  return {
    paths: PATHS.map((p) => ({ id: p.id, title: p.title, total: p.lessons.length })),
    members: members.map((m) => ({ id: m.id, name: m.name, paths: Object.fromEntries(PATHS.map((p) => [p.id, rows.filter((r) => r.member_id === m.id && r.path_id === p.id && p.lessons.includes(r.lesson_id)).length])) })),
  };
}

module.exports = { PATHS, ALL_LESSONS, forMember, setDone, allMembers, summarize, pathById };
