// Which model serves which feature, gated by an eval (Phase 4).
// Every feature has a default (the tier's OpenAI model). A different model becomes the route for a feature only after
// evalRoute() ran that feature's cases on it, every case ran, the pass rate met the bar, and the model has a known
// price (so the spend caps can count it). The result is stored in llm_routes; demote() switches a route back.
const adb = require("../db");
const { sqlNow } = require("../db/time");
const { providers } = require("./providers");

const PASS_BAR = 0.9;
const TIER_DEFAULTS = {
  cheap: () => ({ provider: "openai", model: process.env.AGENT_MODEL_CHEAP || process.env.OPENAI_MODEL || "gpt-6-luna" }),
  mid: () => ({ provider: "openai", model: process.env.AGENT_MODEL_MID || "gpt-6.1-sol" }),
  top: () => ({ provider: "openai", model: process.env.AGENT_MODEL_TOP || "gpt-6-astra" }),
};

async function resolve(feature, tier = "mid") {
  if (!TIER_DEFAULTS[tier]) throw new Error(`Unknown tier "${tier}".`);
  const row = feature ? await adb.one("SELECT provider, model, status FROM llm_routes WHERE feature = ?", [feature]) : null;
  if (row && row.status === "promoted" && providers[row.provider]?.configured()) return { ...pick(row), source: "route" };
  return { ...TIER_DEFAULTS[tier](), source: "default" };
}
const pick = (r) => ({ provider: r.provider, model: r.model });

async function record({ feature, tier = "mid", provider, model, status, passRate, cases, note = null }) {
  await adb.run(`INSERT INTO llm_routes (feature, tier, provider, model, status, pass_rate, cases, eval_at, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (feature) DO UPDATE SET tier = excluded.tier, provider = excluded.provider, model = excluded.model, status = excluded.status,
      pass_rate = excluded.pass_rate, cases = excluded.cases, eval_at = excluded.eval_at, note = excluded.note`,
  [feature, tier, provider, model, status, passRate, cases, sqlNow(), note]);
}

// cases: array; run(case, { provider, model }) -> output (may throw); score(case, output) -> boolean or { pass }.
async function evalRoute({ feature, tier = "mid", provider, model, cases, run, score, passBar = PASS_BAR }) {
  if (!providers[provider]) throw new Error(`Unknown provider "${provider}".`);
  if (!cases?.length) throw new Error("An eval needs at least one case.");
  let ran = 0, passed = 0;
  for (const c of cases) {
    try {
      const s = score(c, await run(c, { provider, model }));
      ran++;
      if (s === true || s?.pass) passed++;
    } catch { /* a case that errors counts as not run, so the route can't be promoted */ }
  }
  const rate = passed / cases.length;
  const priced = !!providers[provider].price(model);
  let status = "promoted", note = null;
  if (ran < cases.length) { status = "rejected"; note = `${cases.length - ran} case(s) errored`; }
  else if (rate < passBar) { status = "rejected"; note = `pass rate ${(rate * 100).toFixed(0)}% under ${(passBar * 100).toFixed(0)}%`; }
  else if (!priced) { status = "rejected"; note = "no known price (set LLM_PRICES_JSON), so spend caps could not count it"; }
  await record({ feature, tier, provider, model, status, passRate: rate, cases: cases.length, note });
  return { feature, provider, model, status, passRate: rate, cases: cases.length, note };
}

async function demote(feature, note = "demoted by hand") {
  await adb.run("UPDATE llm_routes SET status = 'demoted', note = ?, eval_at = ? WHERE feature = ?", [note, sqlNow(), feature]);
}

const list = () => adb.many("SELECT feature, tier, provider, model, status, pass_rate, cases, eval_at, note FROM llm_routes ORDER BY feature");

module.exports = { resolve, evalRoute, record, demote, list, PASS_BAR, TIER_DEFAULTS };
