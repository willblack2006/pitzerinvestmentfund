// Runtime LLM interface (Phase 4): complete({ feature, tier, system, user, schema? }) picks the provider and model for the
// feature (its promoted route, else the tier default) and calls it. See routes.js for how a route is earned.
const routes = require("./routes");
const { providers } = require("./providers");

async function complete({ feature, tier = "mid", ...req }, opts) {
  const r = await routes.resolve(feature, tier);
  const out = await providers[r.provider].complete({ ...req, model: r.model, feature }, opts);
  return { ...out, provider: r.provider, route: r.source };
}

module.exports = { complete, routes, providers };
