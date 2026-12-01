// Golden-data runner: loads test/golden/cases/*.json, shapes the recorded SEC fixture with the app's own code,
// and compares to the hand-verified expected values. Pure and offline.
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..", "..");
const { shapeCompanyFacts } = require("../../lib/sources/sec");

function loadCases(dir = path.join(__dirname, "cases")) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
}

// Value of the series for `metric` that ends on `end` (and, if given, filed on `form`).
function actualValue(shaped, check) {
  const series = shaped[check.metric];
  if (!Array.isArray(series)) return undefined;
  const p = series.find((x) => x.end === check.end && (!check.form || x.form === check.form));
  return p ? p.val : undefined;
}

function within(actual, expected, tolerance) {
  if (actual === undefined || actual === null) return false;
  if (tolerance === "exact") return actual === expected;
  const m = /^rel:([0-9.]+)$/.exec(tolerance || "");
  if (!m) throw new Error(`bad tolerance "${tolerance}" (use "exact" or "rel:0.005")`);
  return Math.abs(actual - expected) <= Math.abs(expected) * Number(m[1]);
}

function validateCheck(c) {
  const missing = ["id", "metric", "end", "expected", "tolerance", "source", "verifiedBy", "verifiedOn"].filter((k) => c[k] === undefined || c[k] === "");
  return missing.length ? `${c.id || "(no id)"}: missing ${missing.join(", ")}` : null;
}

// Returns [{ id, ok, actual, expected }] for one case file's checks.
function runCase(testCase, readFixture = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), "utf8"))) {
  const shaped = shapeCompanyFacts(readFixture(testCase.fixture), testCase.cik);
  return testCase.checks.map((c) => {
    const actual = actualValue(shaped, c);
    return { id: c.id, ok: within(actual, c.expected, c.tolerance), actual, expected: c.expected, tolerance: c.tolerance };
  });
}

module.exports = { loadCases, runCase, validateCheck, within, actualValue };
