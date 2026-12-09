// "AI is off": no provider has a key. One response shape for every AI route, and one check. It never names env vars.
const AI_OFF = { code: "ai_off", error: "Ask PIF is switched off right now. An admin can turn it on." };
const aiOn = () => require("../llm/providers").anyConfigured();
// Sends the 503 and returns true when AI is off.
function guard(res) {
  if (aiOn()) return false;
  res.status(503).json(AI_OFF);
  return true;
}
module.exports = { AI_OFF, aiOn, guard };
