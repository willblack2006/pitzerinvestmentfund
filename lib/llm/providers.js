// Model providers behind one call shape (Phase 4). complete({ model, system, user, schema?, schemaName?, maxOutputTokens?, effort? })
// resolves to { text, json, model, usage: { input, output }, costUsd } where costUsd is null for a model with no known price.
// Prices (USD per million tokens) come from the provider's own table (OpenAI: lib/sources/openai.js) or, for any model,
// from LLM_PRICES_JSON='{"model-name":{"input":1,"output":5}}'. A model without a price can't be promoted to a route
// (lib/llm/routes.js), because spend caps could not count it.
const openai = require("../sources/openai");

const extraPrices = () => { try { return JSON.parse(process.env.LLM_PRICES_JSON || "{}"); } catch { return {}; } };
// Built-in prices (USD per million tokens) for the Anthropic models the app uses; LLM_PRICES_JSON overrides them.
const BUILTIN_PRICES = {
  "claude-haiku-5-5": { input: 1, output: 5 },
  "claude-sonnet-5-5": { input: 3, output: 15 },
  "claude-opus-5-5": { input: 15, output: 75 },
};
const priceOf = (model) => extraPrices()[model] || BUILTIN_PRICES[model] || null;
const cost = (price, usage) => (price ? (usage.input * price.input + usage.output * price.output) / 1e6 : null);

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const ANTHROPIC_TIMEOUT_MS = () => Number(process.env.ANTHROPIC_TIMEOUT_MS) || 60000;

const providers = {
  openai: {
    configured: () => openai.configured(),
    async complete({ model, system, user, schema = null, schemaName = "result", maxOutputTokens = 4000, effort = "low", feature = "llm", _probe = false }) {
      const out = await openai.respond({ system, user, schema, schemaName, effort, maxOutputTokens, useModel: model, feature, probe: _probe });
      let json = null;
      if (schema) { try { json = JSON.parse(out.text); } catch { throw new Error("The model's answer was malformed."); } }
      const costUsd = priceOf(model) ? cost(priceOf(model), out.usage) : (openai.costOf(out.model, out.usage) ?? null);
      return { text: out.text, json, model: out.model, usage: out.usage, costUsd };
    },
    price: (model) => priceOf(model) || (openai.priceFor(model)),
  },
  anthropic: {
    configured: () => !!process.env.ANTHROPIC_API_KEY,
    async complete({ model, system, user, schema = null, schemaName = "result", maxOutputTokens = 4000, _probe = false }, { fetchImpl = fetch, sleep = sleepMs } = {}) {
      if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY not configured");
      const quota = require("./quota");
      if (!_probe) await quota.assertOpen("anthropic");
      const body = { model, max_tokens: maxOutputTokens, system, messages: [{ role: "user", content: user }] };
      // Structured output: force a tool call whose input schema is the requested schema.
      if (schema) { body.tools = [{ name: schemaName, description: "Return the result.", input_schema: schema }]; body.tool_choice = { type: "tool", name: schemaName }; }
      // One timeout per attempt and one retry on 429/5xx or a timeout.
      let res;
      for (let attempt = 0; ; attempt++) {
        try {
          res = await fetchImpl("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(ANTHROPIC_TIMEOUT_MS()),
          });
        } catch (err) {
          if (attempt === 0) { await sleep(1000); continue; }
          throw new Error(`Anthropic request failed: ${err.name === "TimeoutError" ? `no answer in ${ANTHROPIC_TIMEOUT_MS() / 1000}s` : err.message}`);
        }
        if (res.ok) break;
        if (attempt === 0 && (res.status === 429 || res.status >= 500)) { await sleep(1000); continue; }
        const eb = typeof res.json === "function" ? await res.json().catch(() => null) : null;
        const typed = await quota.fromVendor("anthropic", { status: res.status, type: eb?.error?.type, message: eb?.error?.message });
        if (typed) throw typed;
        throw new Error(`Anthropic API error ${res.status}`);
      }
      if (!_probe) quota.noteSuccess("anthropic").catch(() => {});
      const j = await res.json();
      if (j.stop_reason === "max_tokens") throw new Error("The model's answer was cut off (max_tokens).");
      const text = (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
      const tool = (j.content || []).find((b) => b.type === "tool_use");
      if (schema && !tool) throw new Error("The model's answer was malformed.");
      const usage = { input: j.usage?.input_tokens || 0, output: j.usage?.output_tokens || 0 };
      return { text: schema ? JSON.stringify(tool.input) : text, json: schema ? tool.input : null, model: j.model || model, usage, costUsd: cost(priceOf(model), usage) };
    },
    price: (model) => priceOf(model),
  },
};

// Every provider's complete() goes through one wrapper: budget.check() before the call, and (for providers that
// don't log their own calls) the cost logged after it. OpenAI logs through its own hooks (lib/agents/budget.js install).
const budget = require("../agents/budget");
for (const [name, p] of Object.entries(providers)) {
  const inner = p.complete;
  p.complete = async (args = {}, opts) => {
    await budget.check({ memberId: args.memberId ?? null, skipQuota: !!args._probe || name !== "openai" });
    const out = await inner.call(p, args, opts);
    if (name !== "openai") {
      try { await budget.logAppCall({ feature: args.feature || "llm", model: out.model, usage: out.usage, costUsd: out.costUsd ?? 0, provider: name }); }
      catch (err) { console.error(`[llm] usage log failed (${name}):`, err.message); }
    }
    return out;
  };
}

// True when at least one provider has a key: the gate for "AI is on".
const anyConfigured = () => Object.values(providers).some((p) => p.configured());

module.exports = { providers, priceOf, anyConfigured, BUILTIN_PRICES };
