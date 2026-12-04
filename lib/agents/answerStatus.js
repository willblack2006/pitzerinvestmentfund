// How much an answer can be trusted, decided from the run's evidence rather than the model's say-so (Phase 5b):
//   answered      every claim names a source the run actually read and no number is unbacked
//   partial       some claims or numbers are not backed
//   insufficient  nothing in the run backs the answer: the tools had no data, or no claim cites a source read
// `missing` says what is lacking, in words a member can read.
function answerStatus({ claims = [], unbackedNumbers = [] } = {}) {
  const sourced = claims.filter((c) => c.sourced).length;
  if (!sourced) return { status: "insufficient", missing: ["No data the app holds backs this answer."] };
  const missing = [];
  if (claims.length > sourced) missing.push(`${claims.length - sourced} source${claims.length - sourced === 1 ? " was" : "s were"} named but never read.`);
  if (unbackedNumbers.length) missing.push(`No tool result backs: ${unbackedNumbers.slice(0, 6).join(", ")}.`);
  return { status: missing.length ? "partial" : "answered", missing };
}

module.exports = { answerStatus };
