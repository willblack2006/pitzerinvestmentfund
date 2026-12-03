// Provenance columns (Phase 1 rule R7): every stored market number says where it came from.
// source: provider name, as_of: when the provider says the number is from, license: internal | redistributable.
// Mirrors db/migrations/pg/0006_provenance.sql. Idempotent.
const INTERNAL = ["positions", "pitches", "research_notes", "nav_history", "dividends", "paper_trades", "paper_seasons", "thesis_catalysts"];
const SEC = ["thirteenf_filings", "thirteenf_filers", "thirteenf_positions"];

module.exports = function apply(db, { addColumn }) {
  if (process.env.SKIP_PROVENANCE) return;   // scripts/gen-pg-ddl.js: the Postgres side adds these in 0006
  const cols = (t) => new Set(db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all().map((r) => r.name));
  const add = (t, srcDefault, licDefault) => {
    const have = cols(t);
    if (!have.size) return;
    if (!have.has("source")) addColumn(t, "source", srcDefault ? `TEXT DEFAULT '${srcDefault}'` : "TEXT");
    if (!have.has("as_of")) addColumn(t, "as_of", "TEXT");
    if (!have.has("license")) addColumn(t, "license", `TEXT NOT NULL DEFAULT '${licDefault}' CHECK (license IN ('internal','redistributable'))`);
  };
  for (const t of INTERNAL) add(t, null, "internal");
  for (const t of SEC) add(t, "sec_13f", "redistributable");
};
