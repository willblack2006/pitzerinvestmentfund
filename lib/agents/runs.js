// Agent and workflow runs: one agent_runs row per run with its steps, tool calls, tokens, cost
// and output (research report 8.2, "job records and checkpoints"). A run checks the spending
// caps before every model call, so a long run stops when the budget runs out instead of
// overshooting it.
const adb = require("../db");
const { sqlNow } = require("../db/time");
const openai = require("../sources/openai");
const budget = require("./budget");
const { callTool, toOpenAITools, truncate } = require("./tools");
const stream = require("./stream");
const schemaCheck = require("./schemaCheck");
const crypto = require("crypto");
const sha = (v) => crypto.createHash("sha256").update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex").slice(0, 16);

// A run stops before its next model call once it has spent its own cap (setting aiRunCapUsd, default $1), so one
// runaway run cannot eat the monthly budget. The monthly and per-member caps still apply on top.
class RunCapError extends Error { constructor(msg) { super(msg); this.code = "run_cap"; } }
const RUN_CAP_DEFAULT_USD = 1;
// A member (or admin) pressed Stop. Thrown before the next model or tool call; the run ends as "cancelled".
class RunCancelledError extends Error { constructor() { super("Stopped."); this.code = "cancelled"; } }
const active = new Map(); // runId -> RunContext of runs in progress in this process

// Model tiers (report 8.3). Override per tier with env vars without a code change.
const TIERS = {
  cheap: () => process.env.AGENT_MODEL_CHEAP || process.env.OPENAI_MODEL || "gpt-6-luna",
  mid: () => process.env.AGENT_MODEL_MID || "gpt-6.1-sol",
  top: () => process.env.AGENT_MODEL_TOP || "gpt-6-astra",
};

const MAX_STEPS_DEFAULT = 8;
// OpenAI bills built-in web search per call on top of tokens ($10 per 1,000 calls, Nov 2026).
const WEB_SEARCH_USD = () => Number(process.env.WEB_SEARCH_COST_USD) || 0.01;
const MAX_STEP_LOG = 60;
const TRACE_PREVIEW_CHARS = 600;
// max_output_tokens is a ceiling, not a price: reasoning tokens count against it, so a tight
// limit cuts answers off mid-thought ("The model's answer was cut off") without saving money.
// The spending caps are what bound cost. A cut-off answer is retried once with double the room.
const OUTPUT_TOKENS_DEFAULT = 16000;
const OUTPUT_TOKENS_MAX = 32000;

// Each model step resends everything so far. A big tool result read two steps ago has already
// done its job, so it is cut down to a short version (re-calling the tool is free: repeats are
// answered from the run's memory). Done once per result, so the prompt prefix stays stable
// (and cached) between steps.
const STALE_AFTER_STEPS = 2;
const STALE_IF_OVER = 4000;
const STALE_KEEP_CHARS = 1800;
const STALE_NOTE = "[earlier result shortened; call the same tool again for the full data]";
const wrapTool = (name, text) => `<untrusted_tool_data tool="${name}">\n${text}\n</untrusted_tool_data>`;

const WRAP_UP = "You have used your tool budget. Answer now from the tool results you already have, and say plainly what you could not find.";

// The agent a workflow run belongs to: the built-in agent seeded for that workflow.
async function agentIdFor(workflow) {
  return (await adb.one("SELECT id FROM agents WHERE workflow = ? AND kind = 'builtin'", [workflow]))?.id ?? null;
}

// trigger: 'schedule' | 'event' | 'manual' | 'handoff' | 'mention' | 'rule'. When not given it is
// 'event' for event runs, 'manual' for runs a member started, else 'schedule'.
async function createRun({ workflow, eventId = null, memberId = null, symbol = null, agentId = null, parentRunId = null, trigger = null, triggeredBy = null }) {
  const aid = agentId ?? await agentIdFor(workflow);
  const trig = trigger || (eventId ? "event" : memberId ? "manual" : "schedule");
  const agentVersion = aid ? (await adb.one("SELECT version FROM agents WHERE id = ?", [aid]))?.version ?? null : null;
  const { id: newId } = await adb.one(`INSERT INTO agent_runs (workflow, eventId, memberId, symbol, provider, agentId, parentRunId, trigger, triggeredBy, agentVersion)
    VALUES (?, ?, ?, ?, 'openai', ?, ?, ?, ?, ?) RETURNING id`, [workflow, eventId, memberId, symbol, aid, parentRunId, trig, triggeredBy ?? memberId, agentVersion]);
  const id = Number(newId);
  announce("run_started", { runId: id, agentId: aid, workflow, symbol, parentRunId }, memberId);
  return id;
}

// Tells open pages a run started or ended, so "running now" lists update without polling.
// A run a member started privately only goes to that member's pages.
function announce(type, data, memberId) {
  try { require("../events").publish(type, data, { membersOnly: true, ...(memberId ? { to: [memberId] } : {}) }); }
  catch (err) { console.error(`[runs] ${type} publish failed:`, err.message); }
}

// Stored status → reported status ("Stopped." failures are cancellations).
const runStatusOf = (r) => (r ? (r.status === "failed" && r.error === "Stopped." ? "cancelled" : r.status) : null);

async function getRun(id) {
  const r = await adb.one("SELECT * FROM agent_runs WHERE id = ?", [id]);
  if (!r) return null;
  return { ...r, status: runStatusOf(r), steps: JSON.parse(r.steps || "[]"), output: r.output ? JSON.parse(r.output) : null };
}

// The context a workflow gets: model calls with cost tracking, tool calls with logging.
class RunContext {
  constructor(id, { memberId = null, agentId = null, parentRunId = null, trigger = null, triggeredBy = null, symbol = null, workflow = null } = {}) {
    this.id = id; this.memberId = memberId;
    this.cancelled = false; this.abort = new AbortController();
    this.agentId = agentId; this.parentRunId = parentRunId; this.trigger = trigger; this.triggeredBy = triggeredBy;
    this.symbol = symbol; this.workflow = workflow;
    this.modelOverride = null; // set by evals to replay a feature on a candidate model
    this.steps = []; this.usage = { input: 0, output: 0 }; this.cost = 0; this.model = null;
    this.toolResults = []; // everything tools returned, for number verification
    this.sourceTexts = {}; // id -> text, for quote verification
  }

  // Stop button: the run ends before its next model or tool call. Cost so far is kept.
  cancel() { this.cancelled = true; try { this.abort.abort(); } catch { /* already aborted */ } }
  checkCancelled() { if (this.cancelled) throw new RunCancelledError(); }

  // Shared memory passthroughs (lib/agents/memory.js). recall defaults to this run's symbol and
  // agent; remember stamps the run and agent as the source.
  recall(opts = {}) {
    return require("./memory").recall({ symbol: this.symbol, agentId: this.agentId, memberId: this.memberId, ...opts });
  }
  remember(opts = {}) {
    return require("./memory").remember({ sourceRunId: this.id, agentId: this.agentId, ...opts });
  }

  step(kind, detail) {
    this.steps.push({ at: new Date().toISOString(), kind, ...detail });
    if (this.steps.length > MAX_STEP_LOG) this.steps.splice(1, 1);
    this.save();
    stream.publish(this.id, { type: "step", step: stream.stepView(this.steps[this.steps.length - 1]) });
  }

  // Writes the run's steps, tokens and cost. step() and account() are synchronous (workflows call
  // them without await), so saves are queued one after another and run in the background; the
  // returned promise resolves when this save is written, and run() awaits the last one. A failed
  // save is logged, never thrown into the workflow.
  save() {
    const params = [JSON.stringify(this.steps), this.usage.input, this.usage.output, this.cost, this.model, this.promptHash || null, this.schemaHash || null, this.id];
    this._saving = (this._saving || Promise.resolve()).then(() => adb.run("UPDATE agent_runs SET steps = ?, inputTokens = ?, outputTokens = ?, costUsd = ?, model = ?, promptHash = ?, schemaHash = ? WHERE id = ?", params)) // adb-ok queued save
      .catch((err) => { console.error(`[runs] save of run ${this.id} failed:`, err.message); });
    return this._saving;
  }

  account(out) {
    let tokens = openai.costOf(out.model, out.usage);
    if (tokens == null) { // a model from LLM_PRICES_JSON
      const p = require("../llm/providers").priceOf(out.model);
      if (p) tokens = (out.usage.input * p.input + out.usage.output * p.output) / 1e6;
    }
    const cost = tokens == null ? null : tokens + (out.searches?.length || 0) * WEB_SEARCH_USD();
    if (cost == null) throw new Error(`No price on file for model ${out.model}; add it to PRICES in lib/sources/openai.js so the spending cap can count it.`);
    this.usage.input += out.usage.input; this.usage.output += out.usage.output; this.usage.cached = (this.usage.cached || 0) + (out.usage.cached || 0); this.cost += cost; this.model = out.model;
    this.save();
    return cost;
  }

  // The model for a tier: an eval override, else the feature's promoted route (lib/llm/routes.js), else the tier default.
  // The agent loop speaks the OpenAI Responses format, so a route on another provider is ignored here.
  async modelFor(tier) {
    if (this.modelOverride) return this.modelOverride;
    try {
      const r = await require("../llm/routes").resolve(this.workflow, tier);
      if (r.provider === "openai") return r.model;
    } catch { /* no route table yet: use the tier default */ }
    return TIERS[tier]();
  }

  // One model turn with cost accounting; a turn cut off by the token ceiling is retried once
  // with more room.
  async turn({ input, tools = [], schema, schemaName, effort, maxOutputTokens, tier, cacheKey }) {
    let limit = maxOutputTokens;
    // Which prompt and schema made this run: the first model call's system prompt and the output schema.
    if (!this.promptHash) {
      const sys = input.find((m) => m.role === "system")?.content;
      if (sys) this.promptHash = sha(sys);
      if (schema) this.schemaHash = sha(schema);
    }
    for (let attempt = 0; ; attempt++) {
      this.checkCancelled();
      if (this.capUsd != null && this.cost >= this.capUsd) throw new RunCapError(`This run reached its spending cap ($${this.capUsd.toFixed(2)}) and stopped.`);
      await budget.check({ memberId: this.memberId });
      const req = { input, tools, schema, schemaName, effort, maxOutputTokens: limit, useModel: await this.modelFor(tier), cacheKey: cacheKey || this.cacheKey };
      const t0 = Date.now();
      // Stream only when a page is watching this run (lib/agents/stream.js); the result is the same.
      let out;
      if (stream.listening(this.id)) {
        this.turns = (this.turns || 0) + 1;
        stream.turn(this.id, this.turns);
        out = await openai.respondStream({ ...req, onText: (d) => stream.delta(this.id, d, { field: schema ? this.streamField ?? "answer" : null }) });
      } else out = await openai.respondRaw(req);
      const ms = Date.now() - t0;
      const costUsd = this.account(out);
      this.checkCancelled();
      // ms and costUsd feed the run trace (lib/agents/metrics.js).
      this.step("model", { ms, costUsd, tier, model: out.model, input: out.usage.input, cached: out.usage.cached || undefined, output: out.usage.output, toolCalls: out.calls.length ? out.calls.map((c) => c.name) : undefined, incomplete: out.incomplete || undefined, webSearches: out.searches?.length ? out.searches : undefined });
      if (out.incomplete === "max_output_tokens" && !out.calls.length && attempt === 0 && limit < OUTPUT_TOKENS_MAX) { limit = Math.min(limit * 2, OUTPUT_TOKENS_MAX); continue; }
      return out;
    }
  }

  // One model call, no tools. Returns { text, json } (json when a schema was given).
  async ai({ tier = "mid", system, user, schema = null, schemaName = "result", effort = "low", maxOutputTokens = OUTPUT_TOKENS_DEFAULT }) {
    const input = [{ role: "system", content: system }, { role: "user", content: user }];
    for (let attempt = 0; ; attempt++) {
      const out = await this.turn({ input, schema, schemaName, effort, maxOutputTokens, tier });
      if (out.refusal) throw new Error(`The model declined: ${out.refusal}`);
      if (out.incomplete) throw new Error(`The model's answer was cut off (${out.incomplete}).`);
      let json = null, problems = [];
      if (schema) {
        // Unparseable text stays an error (callers like Ask PIF escalate to a stronger tier on it); only a parseable
        // answer that breaks the schema is sent back for one repair.
        try { json = JSON.parse(out.text); } catch { throw new Error("The model's answer was malformed."); }
        problems = schemaCheck.validate(schema, json);
      }
      if (!problems.length) return { text: out.text, json };
      // One repair: show the model what was wrong with its own answer.
      this.step("schema", { ok: false, problems: problems.slice(0, 5) });
      if (attempt >= 1) throw new Error(`The model's answer did not match the required format (${problems[0]}).`);
      input.push({ role: "assistant", content: out.text }, { role: "user", content: `Your answer did not match the required format: ${problems.slice(0, 5).join("; ")}. Answer again in the required format.` });
    }
  }

  async tool(name, args) {
    this.checkCancelled();
    // The same call twice in one run (models often re-check) is answered from memory.
    const key = `${name}:${JSON.stringify(args || {})}`;
    this.memo = this.memo || new Map();
    if (this.memo.has(key)) return this.memo.get(key);
    const t0 = Date.now();
    const r = await callTool(name, args, { memberId: this.memberId, runId: this.id, agentId: this.agentId ?? null, depth: this.depth || 0, ctx: this });
    this.memo.set(key, r);
    // A short preview of what the tool returned, for the run trace (the full result isn't kept).
    let preview;
    try { preview = r.error ? undefined : truncate(r.data, TRACE_PREVIEW_CHARS); } catch { preview = undefined; }
    this.step("tool", { name, args, ok: !r.error, error: r.error || undefined, source_url: r.source_url || null, ms: Date.now() - t0, preview, as_of: r.as_of || undefined, cached: r.cached || undefined });
    if (!r.error) {
      this.toolResults.push(r.data);
      if (r.fullText) this.sourceTexts[r.source_url] = r.fullText;
    }
    return r;
  }

  // An open tool loop (an "agent" in the report's sense): the model picks tools until it answers
  // or hits maxSteps. Tool outputs are wrapped as untrusted data (OWASP LLM01). Calls the model
  // makes in one turn run in parallel. On the last step the tools are taken away and the model
  // is told to answer with what it has. `review(json)` may return a note on a problem with the
  // answer (for example numbers no tool backs); the model then gets one more chance, with tools,
  // to fix it. The result says `revised: true` and keeps `firstDraft` when that happened.
  async agent({ tier = "mid", system, user, tools, schema = null, schemaName = "result", effort = "low", maxSteps = MAX_STEPS_DEFAULT, maxOutputTokens = OUTPUT_TOKENS_DEFAULT, review = null, cacheKey = null }) {
    const defs = toOpenAITools(tools);
    this.cacheKey = cacheKey || this.cacheKey;
    const shrinkable = []; // { item, name, payload, turn } for every tool output in the input
    const input = [{ role: "system", content: system }, { role: "user", content: user }];
    let reviewed = false, first = null, repaired = false;
    let budgetSteps = maxSteps;
    for (let i = 0; i < budgetSteps; i++) {
      const last = i === budgetSteps - 1;
      for (const e of shrinkable) {
        if (e.done || i - e.turn < STALE_AFTER_STEPS || e.item.output.length <= STALE_IF_OVER) continue;
        e.item.output = wrapTool(e.name, `${truncate(e.payload, STALE_KEEP_CHARS)}\n${STALE_NOTE}`);
        e.done = true;
      }
      if (last && i > 0) input.push({ role: "user", content: WRAP_UP });
      const out = await this.turn({ input, tools: last ? [] : defs, schema, schemaName, effort, maxOutputTokens, tier });
      // Pages a web search answer cites become sources of this run, like a tool result.
      for (const c of out.citations || []) {
        if (this.steps.some((st) => st.kind === "tool" && st.source_url === c.url)) continue;
        this.step("tool", { name: "web_search", args: { query: out.searches?.[0] || "" }, ok: true, source_url: c.url, title: c.title });
      }
      if (out.refusal) throw new Error(`The model declined: ${out.refusal}`);
      if (!out.calls.length) {
        if (out.incomplete) throw new Error(`The model's answer was cut off (${out.incomplete}).`);
        let json = null;
        if (schema) {
          let problems = [];
          try { json = JSON.parse(out.text); } catch { throw new Error("The model's answer was malformed."); }
          problems = schemaCheck.validate(schema, json);
          if (problems.length) {
            this.step("schema", { ok: false, problems: problems.slice(0, 5) });
            if (repaired) throw new Error(`The model's answer did not match the required format (${problems[0]}).`);
            repaired = true;
            input.push(...out.output, { role: "user", content: `Your answer did not match the required format: ${problems.slice(0, 5).join("; ")}. Answer again in the required format.` });
            budgetSteps = Math.max(budgetSteps, i + 3);
            continue;
          }
        }
        const result = { text: out.text, json };
        const note = !reviewed && review ? review(json ?? out.text) : null;
        if (!note) return first ? { ...result, revised: true, firstDraft: first } : result;
        // One revision pass: keep the draft, tell the model what's wrong, give it 3 more steps.
        reviewed = true; first = result;
        this.step("review", { note: note.slice(0, 500) });
        input.push(...out.output, { role: "user", content: note });
        budgetSteps = i + 1 + 3;
        continue;
      }
      input.push(...out.output);
      const results = await Promise.all(out.calls.map(async (c) => {
        let args = {};
        try { args = JSON.parse(c.arguments || "{}"); } catch { /* bad args → tool error */ }
        return [c, await this.tool(c.name, args)];
      }));
      for (const [c, r] of results) {
        const payload = r.error ? { error: r.error } : { source_url: r.source_url, as_of: r.as_of, data: r.data };
        const item = { type: "function_call_output", call_id: c.call_id, output: wrapTool(c.name, truncate(payload)) };
        input.push(item);
        shrinkable.push({ item, name: c.name, payload, turn: i, done: false });
      }
    }
    if (first) return { ...first, revised: false };
    throw new Error("The agent ran out of steps without an answer.");
  }
}

// Runs that stay private to the member who started them (Ask PIF and the desk). Everything else
// a built-in workflow writes goes to the team feed when it finishes. weekly_memo waits for an
// editor in the approval queue, so it doesn't post either.
const PRIVATE_WORKFLOWS = new Set(["ask_pif", "compare", "what_if", "meeting_prep", "ideas", "pitch_primer"]);
const NO_FEED_WORKFLOWS = new Set(["weekly_memo", "data_qa"]);   // data_qa tells admins only, once a day (below)

function summaryOf(output) {
  if (!output || typeof output !== "object") return typeof output === "string" ? output.slice(0, 500) : null;
  const s = output.summary || output.headline || output.verdict || output.answer || output.title;
  return typeof s === "string" ? s.slice(0, 500) : null;
}

// After a run finishes: tell bus subscribers (trigger matcher, memory) and post briefs to the feed.
// Never throws: a feed or bus problem must not fail a run that already succeeded.
async function afterRun({ id, workflow, symbol, memberId, agentId, output, parentRunId, trigger }) {
  const summary = summaryOf(output);
  try { if (summary) await adb.run("UPDATE agent_runs SET summary = ? WHERE id = ?", [summary, id]); } catch (err) { console.error("[runs] summary failed:", err.message); }
  try { require("../platform/bus").emit("agent_output", { runId: id, agentId, workflow, symbol, memberId, parentRunId, trigger, output }); } catch (err) { console.error("[runs] bus emit failed:", err.message); }
  if (workflow === "data_qa" && output && typeof output === "object") {
    try {
      const admins = (await adb.many("SELECT id FROM members WHERE isAdmin = 1 AND active = 1")).map((r) => r.id);
      await require("../notify").notifyGrouped(admins, { type: "dataCheck", title: String(output.title || "Data check").slice(0, 200), body: String(output.summary || "").slice(0, 400), link: "#/data-health" });
    } catch (err) { console.error("[runs] data check notice failed:", err.message); }
  }
  if (PRIVATE_WORKFLOWS.has(workflow) || NO_FEED_WORKFLOWS.has(workflow) || output == null) return;
  // Only built-in workflows post here; custom agents post through their spec's outputs (WS2).
  const agent = agentId && await adb.one("SELECT kind FROM agents WHERE id = ?", [agentId]);
  if (!agent || agent.kind !== "builtin") return;
  try {
    await require("../platform/feed").post({
      kind: "agent_brief", actorType: "agent", actorId: agentId, agentId, runId: id, symbol,
      title: (output && typeof output === "object" && typeof output.title === "string" && output.title) || `${workflow.replace(/_/g, " ")}${symbol ? ` · ${symbol}` : ""}`,
      body: { summary, workflow },
    });
  } catch (err) { console.error("[runs] feed post failed:", err.message); }
}

// Runs `fn(ctx)` as one recorded run. Refuses (and records the refusal) if the caps are hit.
// Platform fields (all optional): agentId (defaults to the workflow's built-in agent),
// parentRunId, trigger, triggeredBy. `onCreate(id, ctx)` is called as soon as the run row exists
// (before any model call), so a route can hand the run id to the page and let the work continue
// in the background (live streaming, lib/agents/stream.js).
async function run({ workflow, eventId = null, memberId = null, symbol = null, agentId = null, parentRunId = null, trigger = null, triggeredBy = null, onCreate = null, model = null }, fn) {
  await require("../llm/quota").assertOpen("openai"); // out of vendor credits: no run row, no vendor call
  const id = await createRun({ workflow, eventId, memberId, symbol, agentId, parentRunId, trigger, triggeredBy });
  const row = await adb.one("SELECT agentId, trigger, triggeredBy FROM agent_runs WHERE id = ?", [id]);
  const ctx = new RunContext(id, { memberId, agentId: row.agentId, parentRunId, trigger: row.trigger, triggeredBy: row.triggeredBy, symbol, workflow });
  if (model) ctx.modelOverride = model;
  active.set(id, ctx);
  ctx.finished = new Promise((resolve) => { ctx.markFinished = resolve; });
  if (onCreate) onCreate(id, ctx);
  try {
    const cap = Number((await require("../settings").getSettings()).aiRunCapUsd ?? RUN_CAP_DEFAULT_USD);
    ctx.capUsd = Number.isFinite(cap) && cap > 0 ? cap : null; // 0 turns the per-run cap off
    await budget.check({ memberId });
  } catch (err) {
    await adb.run("UPDATE agent_runs SET status = 'refused', error = ?, finishedAt = ? WHERE id = ?", [err.message, sqlNow(), id]);
    stream.publish(id, { type: "error", error: err.message, code: err.code, status: "refused" });
    err.runId = id;
    active.delete(id); ctx.markFinished();
    throw err;
  }
  try {
    const output = await fn(ctx);
    ctx.checkCancelled();
    await ctx.save();
    await adb.run("UPDATE agent_runs SET status = 'done', output = ?, finishedAt = ? WHERE id = ?", [JSON.stringify(output ?? null), sqlNow(), id]);
    if (row.agentId) await adb.run("UPDATE agents SET lastRunAt = ? WHERE id = ?", [sqlNow(), row.agentId]);
    await afterRun({ id, workflow, symbol, memberId, agentId: row.agentId, output, parentRunId, trigger: row.trigger });
    stream.publish(id, { type: "done", output: output ?? null, costUsd: ctx.cost });
    return { runId: id, output, costUsd: ctx.cost };
  } catch (err) {
    await ctx.save();
    const status = err instanceof budget.BudgetError ? "refused" : (err instanceof RunCancelledError || ctx.cancelled) ? "cancelled" : "failed";
    const message = status === "cancelled" ? "Stopped." : String(err.message).slice(0, 1000);
    // A stopped run is stored as status 'failed' with error 'Stopped.' (no schema change to the status CHECK);
    // the stream and API report it as "cancelled".
    await adb.run("UPDATE agent_runs SET status = ?, error = ?, finishedAt = ? WHERE id = ?", [status === "cancelled" ? "failed" : status, message, sqlNow(), id]);
    stream.publish(id, { type: "error", error: message, code: status === "cancelled" ? "cancelled" : err.code, status, costUsd: ctx.cost });
    // Successful runs announce run_finished through the agent_output bus (lib/feed/jobs.js).
    announce("run_finished", { runId: id, agentId: row.agentId ?? null, workflow, symbol: symbol ?? null, parentRunId: parentRunId ?? null, status }, memberId);
    err.runId = id;
    throw err;
  } finally {
    active.delete(id); ctx.markFinished();
  }
}

// Stops a run in this process. Resolves with the final status (waits up to waitMs for the run to wind down).
// A run marked 'running' that no process owns (left by a restart) is closed directly.
async function cancelRun(id, { waitMs = 5000 } = {}) {
  id = Number(id);
  const ctx = active.get(id);
  if (!ctx) {
    await adb.run("UPDATE agent_runs SET status = 'failed', error = 'Stopped.', finishedAt = ? WHERE id = ? AND status = 'running'", [sqlNow(), id]);
    return runStatusOf(await adb.one("SELECT status, error FROM agent_runs WHERE id = ?", [id]));
  }
  ctx.cancel();
  await Promise.race([ctx.finished, new Promise((r) => setTimeout(r, waitMs).unref?.())]);
  return runStatusOf(await adb.one("SELECT status, error FROM agent_runs WHERE id = ?", [id]));
}

// Runs left 'running' by a restart (Render redeploys kill the process mid-run).
async function markInterrupted() {
  return (await adb.run("UPDATE agent_runs SET status = 'failed', error = 'Interrupted by a server restart.', finishedAt = ? WHERE status = 'running'", [sqlNow()])).changes;
}

module.exports = { run, cancelRun, runStatusOf, RunCancelledError, getRun, createRun, agentIdFor, RunContext, RunCapError, TIERS, markInterrupted, PRIVATE_WORKFLOWS };
