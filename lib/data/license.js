// Every row from a data provider says where it came from and what we may do with it:
//   { source, as_of, license }   license: "internal" (PIF members only) | "redistributable"
// PIF is internal-only for now (decision 2026-12-01); canExpose() is the single switch to flip when that changes.
const LICENSES = ["internal", "redistributable"];

function tag(row, { source, as_of, license = "internal" }) {
  if (!LICENSES.includes(license)) throw new Error(`unknown license "${license}"`);
  return { ...row, source, as_of, license };
}

// audience "members": signed-in PIF members. "public": anyone (API, MCP clients, exports).
function canExpose(row, audience = "members") {
  if (audience === "members") return true;
  return !!row && row.license === "redistributable";
}

module.exports = { LICENSES, tag, canExpose };
