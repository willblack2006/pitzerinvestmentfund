#!/usr/bin/env node
// Model-switch gate: replay one feature's golden cases (eval/agents/<feature>.json) on a candidate model and record
// the result in llm_routes. The route is promoted only when every case ran, the pass rate meets the bar, and the model
// has a known price (see lib/llm/routes.js). Agent runs use a promoted route on their next call, no deploy needed.
//
//   node scripts/eval-route.js ask_pif openai:gpt-6.1-terra           # live, real spend, writes the route
//   node scripts/eval-route.js ask_pif openai:gpt-6.1-terra --fake    # offline: scripted replies (checks the plumbing only)
//   node scripts/eval-route.js ask_pif openai:gpt-6.1-terra --dry     # run, print the verdict, don't write the route
//
// Only OpenAI models can serve agent runs today (the loop speaks the OpenAI Responses format); other providers are
// refused here instead of being "promoted" into a route the loop would ignore.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const args = process.argv.slice(2).filter((a) => !a.startsWith("--") && !a.startsWith("{"));
const flag = (n) => process.argv.includes(`--${n}`);

async function write() {
  await require("../lib/db/bootstrap").bootstrap();
  await require("../lib/llm/routes").record(JSON.parse(process.argv[process.argv.indexOf("--write") + 1]));
  console.log("Saved the route to the database.");
}

async function main() {
  if (process.argv.includes("--write")) return write();
  const [feature, target] = args;
  const [provider, model] = String(target || "").split(":");
  if (!feature || !provider || !model) { console.error("Usage: node scripts/eval-route.js <feature> <provider:model> [--fake] [--dry]"); process.exitCode = 2; return; }
  if (provider !== "openai") { console.error(`Provider "${provider}" can't serve agent runs yet; only openai:<model> can be evaluated.`); process.exitCode = 2; return; }
  const mode = flag("fake") ? "fake" : "live";
  if (mode === "live" && !process.env.OPENAI_API_KEY) { console.error("OPENAI_API_KEY is not set. Use --fake to check the plumbing offline."); process.exitCode = 2; return; }

  // Cases run on a throwaway SQLite database so the workflows' side effects never reach the real app; the verdict is
  // then written to the real database (SQLite or Postgres, whichever the environment points at) by a child process.
  const realEnv = { ...process.env };
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pif-evalroute-")), "eval.db");
  const realDbPath = process.env.DB_PATH || path.join(__dirname, "..", "data", "pif.db");
  if (process.env.DB_DRIVER !== "postgres" && fs.existsSync(realDbPath)) fs.copyFileSync(realDbPath, tmp);
  process.env.DB_PATH = tmp;
  process.env.DB_DRIVER = "sqlite";
  process.env.DISABLE_SCHEDULER = "true";
  if (mode === "fake") process.env.OPENAI_API_KEY ||= "eval-fake";
  await require("../lib/db/bootstrap").bootstrap();
  await require("../lib/settings").setSettings({ aiMonthlyCapUsd: 1000, aiMemberDailyUsd: 1000 });

  const evals = require("../lib/agents/evalAgents");
  const files = evals.loadCaseFiles(evals.CASE_DIR, [feature]);
  if (!files.length) { console.error(`No golden cases for "${feature}" in eval/agents/.`); process.exitCode = 2; return; }
  const file = files[0];
  const fetchImpl = global.fetch;
  const routes = require("../lib/llm/routes");
  const verdict = await routes.evalRoute({
    feature, tier: "cheap", provider, model, cases: file.cases,
    run: async (c, { model: m }) => {
      const r = await evals.runCase(file, c, { mode, fetchImpl, model: m });
      console.log(`${r.pass ? "PASS" : "FAIL"} ${c.id}  $${(r.costUsd || 0).toFixed(4)}${r.notes?.length ? `  · ${r.notes.join("; ")}` : ""}`);
      return r;
    },
    score: (c, r) => r.pass,
  });
  console.log(`\n${feature} on ${provider}:${model}: ${verdict.status} (${(verdict.passRate * 100).toFixed(0)}% of ${verdict.cases} cases${verdict.note ? `, ${verdict.note}` : ""})`);

  if (mode === "live" && !flag("dry")) {
    const { execFileSync } = require("node:child_process");
    execFileSync(process.execPath, [__filename, "--write", JSON.stringify({ feature, tier: "cheap", provider, model, status: verdict.status, passRate: verdict.passRate, cases: verdict.cases, note: verdict.note })], { env: realEnv, stdio: "inherit" });
  }
  process.exitCode = verdict.status === "promoted" ? 0 : 1;
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
