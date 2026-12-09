// Pure helpers: DCF assumptions kept in the URL query (dfcf, dg, dgt, dr), so a valuation can be shared.
import { hashParts, writeViewState } from "./tableData.js";

export const DCF_KEYS = { fcf: "dfcf", g: "dg", gT: "dgt", r: "dr" };

// Values from the hash for keys present; strings (the form fields are strings). Missing keys are left out.
export function readDcfState(hash) {
  const { params } = hashParts(hash);
  const out = {};
  for (const [k, q] of Object.entries(DCF_KEYS)) {
    const v = params.get(q);
    if (v != null && v !== "" && Number.isFinite(Number(v))) out[k] = v;
  }
  return out;
}
// Number of inputs that differ from the filings defaults.
export function changedInputs(values, defaults) {
  return Object.keys(DCF_KEYS).filter((k) => values[k] != null && Number(values[k]) !== Number(defaults[k])).length;
}
// New hash with only the changed inputs written (defaults are removed, so a reset gives a clean URL).
export function dcfHash(hash, values, defaults) {
  const patch = {};
  for (const [k, q] of Object.entries(DCF_KEYS)) patch[q] = values[k] != null && Number(values[k]) !== Number(defaults[k]) ? values[k] : null;
  return writeViewState(hash, patch, {});
}
