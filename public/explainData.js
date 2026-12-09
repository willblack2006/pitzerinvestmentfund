// "How was this computed?" (i.X5): the formula and inputs behind the key holdings and performance
// numbers. Pure data (no DOM) so a test can check every key. `inputs` on the button are the numbers
// the page itself shows, so the popover can never disagree with the page.
export const EXPLAIN = {
  nav: { title: "Net asset value (NAV)", formula: "NAV = sum of (shares x price) over every holding + cash", notes: ["Price is the live quote when there is one, otherwise the last stored price (stale prices are marked).", "This is the one value every page uses (lib/metrics valuePositions)."] },
  weight: { title: "Weight", formula: "weight = holding value / NAV", notes: ["NAV includes cash, so weights plus the Cash row add to 100%.", "GOOG and GOOGL are separate rows. Only the position-cap check adds share classes of one company together."] },
  cashWeight: { title: "Cash weight", formula: "cash weight = cash / NAV", notes: ["Cash is the balance in Settings, adjusted by every ledger entry."] },
  totalGain: { title: "Total gain", formula: "gain = current value - total cost; gain % = value / total cost - 1", notes: ["Computed from the total cost of the lots, not from the rounded average cost shown per share.", "Dividends are not in this number; they land in cash."] },
  dayChange: { title: "Day change", formula: "day change = sum of (price - previous close) x shares; % = change / yesterday's NAV", notes: ["Only holdings with a live previous close are counted; the line says how many were priced.", "Cash earns nothing, so it dilutes the percentage."] },
  twr: { title: "Fund return (time-weighted)", formula: "index(t) = index(t-1) x (NAV(t) - flow(t)) / NAV(t-1); return = last index / 100 - 1", notes: ["Built from the daily NAV snapshots. A day's deposit or withdrawal is treated as arriving at the end of that day, so it is not counted as a gain.", "Days without a full set of live prices are skipped, never filled with stale ones."] },
  excess: { title: "Return versus benchmark", formula: "excess = fund return - benchmark return, over the same dates", notes: ["The benchmark uses adjusted closes (dividends reinvested)."] },
  drift: { title: "Drift", formula: "drift = current weight - target weight (percentage points)", notes: ["Both are shares of NAV including cash. Positive means overweight."] },
  daysToLiquidate: { title: "Days to liquidate", formula: "days = shares held / (participation x average daily volume)", notes: ["Average volume is the 3-month average from the nightly screener snapshot. If there is no volume for a name, no figure is shown."] },
  capExposure: { title: "Position cap check", formula: "exposure = sum of weights of all share classes of one company", notes: ["Compared with the max position size in the investment policy (shown at 0.1% precision)."] },
};

// Plain rows for the popover body: formula, the page's own inputs, then notes.
export function explainRows(key, inputs = []) {
  const e = EXPLAIN[key];
  if (!e) return null;
  return { title: e.title, formula: e.formula, inputs: inputs.filter((i) => Array.isArray(i) && i.length === 2), notes: e.notes || [] };
}
