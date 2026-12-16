// "My sector" lens: the member's chosen sectors (pref mySectors) and a chip that filters a list by them.
// The sector names are the Allocation classification (kept in step with lib/sectors.js SECTORS by a test).
import { getPref, api } from "../shared.js";
export const SECTORS = ["Basic Materials", "Communication Services", "Consumer Cyclical", "Consumer Defensive", "Energy", "Financial Services",
  "Healthcare", "Industrials", "Real Estate", "Technology", "Utilities", "ETF / Fund"];
export const mySectors = () => (getPref("mySectors", []) || []).filter((s) => SECTORS.includes(s));

// Pure: keep rows whose sector is one of `selected` (sectorOf: row -> sector name). No selection keeps all.
export function filterBySector(rows, selected, sectorOf = (r) => r.sector) {
  if (!selected?.length) return rows;
  const want = new Set(selected.map((s) => s.toLowerCase()));
  return rows.filter((r) => want.has(String(sectorOf(r) || "").toLowerCase()));
}

// A "My sector" toggle chip. Hidden (empty string) when the member has not picked a sector yet, with a hint to do so.
export function sectorChip(on, { id = "mySectorChip" } = {}) {
  const mine = mySectors();
  if (!mine.length) return `<a class="small" href="#/account">Pick your sector to filter by it</a>`;
  return `<button type="button" class="filter-chip" id="${id}" aria-pressed="${on ? "true" : "false"}" title="${mine.join(", ")}">My sector${mine.length > 1 ? "s" : ""}: ${mine.join(", ")}</button>`;
}

let mapCache = null, mapAt = 0;
// symbol -> sector for holdings, watchlist and follows (cached for a minute; {} when the call fails).
export async function loadSectorMap() {
  if (mapCache && Date.now() - mapAt < 60000) return mapCache;
  try { mapCache = (await api("/api/sectors/map")).map || {}; mapAt = Date.now(); } catch { return {}; }
  return mapCache;
}
