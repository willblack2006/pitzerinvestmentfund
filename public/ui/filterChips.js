// Typed filter chips for the ideas screener (S2): "pe<20", "growth>0", "mcap>10B", "ret1y>20", "peer:NVDA".
// Pure: parse text to a chip, test a row against chips, and describe the chips in plain language.
export const FIELDS = {
  pe: { label: "P/E", key: "peTTM", unit: "", hint: "pe<20" },
  growth: { label: "revenue growth", key: "revenueGrowthTTM", unit: "%", hint: "growth>0" },
  ret1y: { label: "1-year return", key: "priceChange1Y", unit: "%", hint: "ret1y>20" },
  mcap: { label: "market cap", key: "marketCap", unit: "$", hint: "mcap>10B", scale: 1e6 },
};
const MULT = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };

export function parseNumber(s) {
  const m = /^(-?\d+(?:\.\d+)?)\s*([kmbt])?$/i.exec(String(s).trim());
  if (!m) return null;
  return Number(m[1]) * (m[2] ? MULT[m[2].toLowerCase()] : 1);
}

// Returns { field, op, value } | { field: "peer", value } | { error }.
export function parseChip(text) {
  const t = String(text || "").trim();
  if (!t) return { error: "Type a filter like pe<20 or peer:NVDA." };
  const peer = /^peer\s*:\s*([A-Za-z0-9.\-]{1,10})$/i.exec(t);
  if (peer) return { field: "peer", value: peer[1].toUpperCase() };
  const m = /^([a-z0-9]+)\s*(<=|>=|<|>)\s*(.+)$/i.exec(t);
  if (!m) return { error: `Couldn't read "${t}". Try ${Object.values(FIELDS).map((f) => f.hint).join(", ")} or peer:NVDA.` };
  const field = m[1].toLowerCase();
  if (!FIELDS[field]) return { error: `Unknown field "${m[1]}". Use ${Object.keys(FIELDS).join(", ")} or peer.` };
  const value = parseNumber(m[3]);
  if (value === null) return { error: `"${m[3]}" isn't a number.` };
  return { field, op: m[2], value };
}

function fmtValue(chip) {
  const f = FIELDS[chip.field];
  if (f.unit === "$") {
    const v = chip.value;
    return v >= 1e12 ? `$${+(v / 1e12).toFixed(2)} trillion` : v >= 1e9 ? `$${+(v / 1e9).toFixed(2)} billion` : v >= 1e6 ? `$${+(v / 1e6).toFixed(2)} million` : `$${v}`;
  }
  return `${chip.value}${f.unit}`;
}
const OP_WORD = { "<": "under", "<=": "at most", ">": "over", ">=": "at least" };

export function chipText(chip) {
  if (chip.field === "peer") return `a competitor of ${chip.value}`;
  return `${FIELDS[chip.field].label} ${OP_WORD[chip.op]} ${fmtValue(chip)}`;
}
export const chipLabel = (chip) => (chip.field === "peer" ? `peer:${chip.value}` : `${chip.field}${chip.op}${chip.value}`);

// "Showing companies that are a competitor of NVDA, with P/E under 20 and revenue growth over 0%."
export function describeChips(chips, { shown, total } = {}) {
  const count = shown != null && total != null ? ` (${shown} of ${total})` : "";
  if (!chips.length) return `Showing every candidate${count}.`;
  const peers = chips.filter((c) => c.field === "peer").map((c) => c.value);
  const rest = chips.filter((c) => c.field !== "peer").map(chipText);
  const join = (l) => (l.length < 2 ? l.join("") : `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}`);
  const bits = [];
  if (peers.length) bits.push(`that are a competitor of ${peers.join(" or ")}`);
  if (rest.length) bits.push(`with ${join(rest)}`);
  return `Showing companies ${bits.join(", ")}${count}.`;
}

export function matchesChips(row, chips) {
  return chips.every((c) => {
    if (c.field === "peer") return (row.sourcedFrom || []).includes(c.value);
    const f = FIELDS[c.field];
    const raw = row[f.key];
    if (raw === null || raw === undefined) return false;
    const v = raw * (f.scale || 1);
    return c.op === "<" ? v < c.value : c.op === "<=" ? v <= c.value : c.op === ">" ? v > c.value : v >= c.value;
  });
}
