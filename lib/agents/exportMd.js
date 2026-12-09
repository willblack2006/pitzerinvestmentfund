// An Ask answer (or desk result) as Markdown with its sources: for "Copy with sources" and "Export as Markdown".
const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const link = (u) => (u ? ` ([source](${String(u).replace(/[()\s]/g, encodeURIComponent)}))` : "");

function answerMarkdown(output, { runId = null, createdAt = null, costUsd = null } = {}) {
  const o = output || {};
  const claims = o.claims || [];
  const lines = [`# ${oneLine(o.question) || "Ask PIF answer"}`, ""];
  if (o.status === "insufficient") lines.push("> Not enough data: treat this as a gap report, not an answer.", "");
  lines.push(String(o.answer || "").trim(), "");
  if (claims.length) {
    lines.push("## Sources", "");
    claims.forEach((c, i) => {
      lines.push(`${i + 1}. ${oneLine(c.text)}${link(c.source_url)}${c.sourced === false ? " (not read by the agent)" : ""}`);
      if (c.quote) lines.push(`   > "${oneLine(c.quote)}"${c.verified ? " (verified quote)" : " (quote not found in the source)"}`);
    });
    lines.push("");
  }
  if ((o.unbackedNumbers || []).length) lines.push(`Numbers to check: ${o.unbackedNumbers.join(", ")}`, "");
  const meta = [runId ? `Run ${runId}` : null, createdAt ? `asked ${createdAt} UTC` : null, costUsd != null ? `cost $${Number(costUsd).toFixed(4)}` : null].filter(Boolean).join(" · ");
  lines.push(`_AI-written research aid, not advice.${meta ? ` ${meta}.` : ""}_`);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n") + "\n";
}

module.exports = { answerMarkdown };
