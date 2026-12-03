// Model providers behind one call shape (Phase 4). complete({ model, system, user, schema?, schemaName?, maxOutputTokens?, effort? })
// resolves to { text, json, model, usage: { input, output }, costUsd } where costUsd is null for a model with no known price.
// Prices (USD per million tokens) come from the provider's own table (OpenAI: lib/sources/openai.js) or, for any model,
// from LLM_PRICES_JSON='{"model-name":{"input":1,"output":5}}'. A model without a price can't be promoted to a route
// (lib/llm/routes.js), because spend caps could not count it.
const openai = require("../sources/openai");

const extraPrices = () => { try { return JSON.parse(process.env.LLM_PRICES_JSON || "{}"); } catch { return {}; } };
const priceOf = (model) => extraPrices()[model] || null;
const cost = (price, usage) => (price ? (usage.input * price.input + usage.output * price.output) / 1e6 : null);

const providers = {
  openai: {
    configured: () => openai.configured(),
    async complete({ model, system, user, schema = null, schemaName = "result", maxOutputTokens = 4000, effort = "low", feature = "llm" }) {
      const out = await openai.respond({ system, user, schema, schemaName, effort, maxOutputTokens, useModel: model, feature });
      let json = null;
      if (schema) { try { json = JSON.parse(out.text); } catch { throw new Error("The model's answer was malformed."); } }
      const costUsd = priceOf(model) ? cost(priceOf(model), out.usage) : (openai.costOf(out.model, out.usage) ?? null);
      return { text: out.text, json, model: out.model, usage: out.usage, costUsd };
    },
    price: (model) => priceOf(model) || (openai.priceFor(model)),
  },
  anthropic: {
    configured: () => !!process.env.ANTHROPIC_API_KEY,
    async complete({ model, system, user, schema = null, schemaName = "result", maxOutputTokens = 4000 }, { fetchImpl = fetch } = {}) {
      if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY not configured");
      const body = { model, max_tokens: maxOutputTokens, system, messages: [{ role: "user", content: user }] };
      // Structured output: force a tool call whose input schema is the requested schema.
      if (schema) { body.tools = [{ name: schemaName, description: "Return the result.", input_schema: schema }]; body.tool_choice = { type: "tool", name: schemaName }; }
      const res = await fetchImpl("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`Anthropic API error ${res.status}`);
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

module.exports = { providers, priceOf };
