// Live agent runs and Ask PIF conversations (WS11).
//   GET  /api/agents/runs/:id/stream     Server-Sent Events: steps, answer text as it is written, done/error
//   GET  /api/ask/threads?scope=mine|team&q=
//   POST /api/ask/threads                { question, agentSlug?, forkOf? } -> 202 { thread, runId }
//   GET  /api/ask/threads/:id            the thread with every turn
//   POST /api/ask/threads/:id/messages   { question, agentSlug? } -> 202 { thread, runId }
//   POST /api/ask/threads/:id/share      { share: true|false }
//   PATCH/DELETE /api/ask/threads/:id    rename / archive
//   GET  /api/ask/agents                 team agents a member can address with @slug
const express = require("express");
const aiOff = require("../lib/agents/aiOff");
const adb = require("../lib/db");
const { requireAi } = require("../middleware/auth");
const openai = require("../lib/sources/openai");
const stream = require("../lib/agents/stream");
const threads = require("../lib/agents/askThreads");

const router = express.Router();
const fail = (res, err) => res.status(err.status && err.status < 600 ? err.status : 502).json({ error: err.message, code: err.code, runId: err.runId || null });

router.get("/agents/runs/:id/stream", requireAi, async (req, res) => {
  const id = Number(req.params.id);
  const run = Number.isInteger(id) ? await adb.one("SELECT * FROM agent_runs WHERE id = ?", [id]) : null;
  if (!(await threads.canWatchRun(req.member, run))) return res.status(404).json({ error: "No such run." });
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    // no-transform also keeps the compression middleware from buffering the stream.
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write("retry: 3000\n\n");
  let closed = false, unsub = () => {}, beat = null, poll = null;
  const end = () => {
    if (closed) return;
    closed = true; unsub(); clearInterval(beat); clearInterval(poll);
    try { res.end(); } catch { /* gone */ }
  };
  const send = (e) => {
    if (closed) return;
    try { res.write(`event: run\ndata: ${JSON.stringify(e)}\n\n`); } catch { end(); return; }
    if (e.type === "done" || e.type === "error") end();
  };
  const fromDb = async () => {
    const r = await adb.one("SELECT status, output, error, costUsd, steps FROM agent_runs WHERE id = ?", [id]);
    if (!r || r.status === "running") return false;
    send(r.status === "done" ? { type: "done", output: r.output ? JSON.parse(r.output) : null, costUsd: r.costUsd } : { type: "error", error: r.error || r.status, status: r.status });
    return true;
  };
  req.on("close", end);
  // Finished before the page connected and no longer in memory: answer from the database.
  if (!stream.known(id) && run.status !== "running") { await fromDb(); return; }
  // Steps logged before this page subscribed (a run started without a listener).
  if (!stream.known(id)) for (const s of JSON.parse(run.steps || "[]")) send({ type: "step", step: stream.stepView(s) });
  unsub = stream.subscribe(id, send);
  beat = setInterval(() => { try { res.write(": ping\n\n"); } catch { end(); } }, 20000);
  // Safety net: a run that finished somewhere this hub didn't hear about (another process).
  poll = setInterval(() => { if (!closed && !stream.known(id)) fromDb().catch(end); }, 5000);
  beat.unref?.(); poll.unref?.();
});

router.get("/ask/agents", requireAi, async (req, res) => res.json({ agents: await threads.addressableAgents(req.member) }));

router.get("/ask/threads", requireAi, async (req, res) => {
  const scope = req.query.scope === "team" ? "team" : "mine";
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 30));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  // One extra row tells whether there is a next page (nextOffset); history is not capped at 30.
  const rows = await threads.listThreads(req.member, { scope, limit: limit + 1, offset, q: req.query.q || "" });
  const more = rows.length > limit;
  res.json({ threads: rows.slice(0, limit), nextOffset: more ? offset + limit : null });
});

router.get("/ask/threads/:id", requireAi, async (req, res) => {
  const t = await threads.threadRow(req.params.id);
  if (!(await threads.canSee(t, req.member))) return res.status(404).json({ error: "No such conversation." });
  res.json(await threads.threadView(t, req.member, { withTurns: true }));
});

router.post("/ask/threads", requireAi, async (req, res) => {
  if (aiOff.guard(res)) return;
  try { res.status(202).json(await threads.createThread(req.member, { question: req.body?.question, agentSlug: req.body?.agentSlug, context: req.body?.context, forkOf: req.body?.forkOf ? Number(req.body.forkOf) : null })); }
  catch (err) { fail(res, err); }
});

router.post("/ask/threads/:id/messages", requireAi, async (req, res) => {
  if (aiOff.guard(res)) return;
  try { res.status(202).json(await threads.addTurn(req.member, Number(req.params.id), { question: req.body?.question, agentSlug: req.body?.agentSlug, context: req.body?.context })); }
  catch (err) { fail(res, err); }
});

router.post("/ask/threads/:id/share", requireAi, async (req, res) => {
  try { res.json(await threads.share(req.member, Number(req.params.id), req.body?.share !== false)); } catch (err) { fail(res, err); }
});

router.patch("/ask/threads/:id", requireAi, async (req, res) => {
  try { res.json(await threads.rename(req.member, Number(req.params.id), req.body?.title)); } catch (err) { fail(res, err); }
});

router.delete("/ask/threads/:id", requireAi, async (req, res) => {
  try { await threads.archive(req.member, Number(req.params.id)); res.status(204).end(); } catch (err) { fail(res, err); }
});

module.exports = router;
module.exports.autoMount = true;
