// One value per metric. The same number (P/E, beta, target, EV/EBITDA, ...) can come from Yahoo,
// Finnhub, Finviz or the SEC filings, and they rarely agree to the decimal. `canonical()` picks one
// by a fixed source order per metric, and says when the others disagree beyond a tolerance, so the
// page shows one value everywhere and a "Sources differ" marker instead of two silent numbers.
//
// Source order (first source with a usable value wins):
//   fundamentals from filings (FCF yield):  sec > yahoo
//   price-derived and consensus metrics (P/E, forward P/E, beta, EV/EBITDA, dividend yield, target):
//                                           yahoo > finnhub > finviz
//   PEG:                                    computed (our definition below) > yahoo > finviz
//   next earnings date:                     yahoo > finnhub > finviz, and a date already in the past loses
//                                           to any future date (a past date is stale, not a competing value)
// Definitions used everywhere in the app:
//   FCF yield = free cash flow (trailing twelve months, operating cash flow minus capex) / market cap
//   PEG       = trailing P/E / next-year analyst EPS growth in percent (growth 0.10 -> divide by 10)

const SPEC = {
  pe: { order: ["yahoo", "finnhub", "finviz"], tol: 0.05 },
  forwardPe: { order: ["yahoo", "finnhub", "finviz"], tol: 0.05 },
  beta: { order: ["yahoo", "finnhub", "finviz"], tol: 0.1 },
  evEbitda: { order: ["yahoo", "finnhub", "finviz"], tol: 0.05 },
  dividendYield: { order: ["yahoo", "finnhub", "finviz"], tol: 0.05 },
  target: { order: ["yahoo", "finviz"], tol: 0.01 },
  peg: { order: ["computed", "yahoo", "finviz"], tol: 0.1 },
  fcfYield: { order: ["sec", "yahoo"], tol: 0.1 },
  earningsDate: { order: ["yahoo", "finnhub", "finviz"], kind: "date" },
};

const finite = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const unwrap = (v) => (v && typeof v === "object" && "raw" in v ? finite(v.raw) : finite(v));

// "2026-11-18", "11/18/2026", "Nov 18 AMC" (year from `ref`) -> "2026-11-18", else null.
function isoDate(v, ref = new Date()) {
  if (v == null) return null;
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s))) return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  if ((m = /^([A-Za-z]{3})[a-z]*\s+(\d{1,2})(?:,?\s+(\d{4}))?/.exec(s))) {
    const mi = MON.indexOf(m[1].toLowerCase());
    if (mi >= 0) {
      const mk = (y) => `${y}-${String(mi + 1).padStart(2, "0")}-${m[2].padStart(2, "0")}`;
      if (m[3]) return mk(m[3]);
      // No year: the next occurrence, allowing a few weeks back for a date that just passed.
      const y = ref.getUTCFullYear(), c = mk(y);
      return Date.parse(`${c}T12:00:00Z`) < ref.getTime() - 60 * 864e5 ? mk(y + 1) : c;
    }
  }
  return null;
}

const differs = (a, b, tol) => {
  const d = Math.abs(a - b), scale = Math.max(Math.abs(a), Math.abs(b));
  return scale > 0 && d / scale > tol;
};

// sources: { yahoo: 25.1, finnhub: 24.3, finviz: { value: 25.4, asOf: "2026-12-14" } } (null/undefined skipped).
// Returns { value, source, asOf, alternates: [{ source, value, asOf?, stale? }], disagree } or a null-valued shell.
function canonical(metric, sources = {}, { today = null } = {}) {
  const spec = SPEC[metric];
  if (!spec) throw new Error(`No canonical spec for ${metric}`);
  const isDate = spec.kind === "date";
  const day = today || require("./index").marketDate();
  const cands = [];
  for (const source of spec.order) {
    const raw = sources[source];
    const rawVal = raw && typeof raw === "object" && "value" in raw ? raw.value : raw;
    const value = isDate ? isoDate(rawVal, new Date(`${day}T12:00:00Z`)) : unwrap(rawVal);
    if (value === null || value === undefined) continue;
    cands.push({ source, value, asOf: (raw && typeof raw === "object" && raw.asOf) || null, stale: isDate ? value < day : false });
  }
  if (!cands.length) return { value: null, source: null, asOf: null, alternates: [], disagree: false };
  const live = cands.filter((c) => !c.stale);
  const pool = live.length ? live : cands;
  const win = pool[0];
  const alternates = cands.filter((c) => c !== win).map((c) => ({ source: c.source, value: c.value, ...(c.asOf ? { asOf: c.asOf } : {}), ...(c.stale ? { stale: true } : {}) }));
  // Stale dates never count as disagreement; numbers disagree when any other value is beyond the tolerance.
  const disagree = pool.some((c) => c !== win && (isDate ? c.value !== win.value : differs(win.value, c.value, spec.tol)));
  return { value: win.value, source: win.source, asOf: win.asOf, ...(win.stale ? { stale: true } : {}), alternates, disagree };
}

// FCF yield as a fraction (0.022 = 2.2%) or null. Needs a positive market cap; negative FCF gives a negative yield.
function fcfYield(fcf, marketCap) {
  const f = finite(fcf), m = finite(marketCap);
  return f !== null && m !== null && m > 0 ? f / m : null;
}

// PEG: P/E divided by next-year EPS growth in percent. Null unless both are positive.
function peg(pe, growthFraction) {
  const p = finite(pe), g = finite(growthFraction);
  return p !== null && g !== null && p > 0 && g > 0 ? p / (g * 100) : null;
}

// Next-year analyst EPS growth (fraction) from a Yahoo quoteSummary's earningsTrend, else null.
function nextYearGrowth(qs) {
  const t = (qs?.earningsTrend?.trend || []).find((x) => x.period === "+1y");
  return unwrap(t?.growth);
}

// Yahoo trailing P/E, falling back to price / trailing EPS.
function yahooPe(qs, price = null) {
  return unwrap(qs?.summaryDetail?.trailingPE) ?? (price && unwrap(qs?.defaultKeyStatistics?.trailingEps) > 0 ? price / unwrap(qs.defaultKeyStatistics.trailingEps) : null);
}

// PEG on the app's one definition from a Yahoo quoteSummary; Yahoo's own pegRatio only when we can't compute.
function pegFromSummary(qs, price = null) {
  const own = peg(yahooPe(qs, price), nextYearGrowth(qs));
  return own ?? unwrap(qs?.defaultKeyStatistics?.pegRatio);
}

// Every canonical metric for one stock.
// in: { qs (Yahoo quoteSummary), price, marketCap, ttmFcf (SEC), finnhub (getCompMetrics row), finviz (stored row), today }
function researchCanonical({ qs = null, price = null, marketCap = null, ttmFcf = null, finnhub = null, finviz = null, today = null } = {}) {
  const sd = qs?.summaryDetail || {}, ks = qs?.defaultKeyStatistics || {}, fd = qs?.financialData || {};
  const cap = unwrap(sd.marketCap) ?? unwrap(qs?.price?.marketCap) ?? finite(marketCap);
  const asOf = finviz?.as_of || null;
  const fv = (v) => (v == null ? null : { value: v, asOf });
  const pe = yahooPe(qs, price);
  // Finnhub's peTTM has matched the forward P/E on some names, which would make a forward number masquerade as
  // trailing; when the two are equal it is not trusted as trailing.
  const fhPe = finnhub && finnhub.peTTM != null && finnhub.forwardPE != null && Math.abs(finnhub.peTTM - finnhub.forwardPE) < 0.05 ? null : finnhub?.peTTM;
  const own = peg(pe, nextYearGrowth(qs));
  const fcfSecYield = fcfYield(ttmFcf, cap);
  const yahooFcfYield = fcfYield(unwrap(fd.freeCashflow), cap);
  const nextEarn = (qs?.calendarEvents?.earnings?.earningsDate || []).map((d) => d?.fmt).find(Boolean) || null;
  return {
    pe: canonical("pe", { yahoo: pe, finnhub: fhPe, finviz: fv(finviz?.pe) }, { today }),
    forwardPe: canonical("forwardPe", { yahoo: unwrap(sd.forwardPE) ?? unwrap(ks.forwardPE), finnhub: finnhub?.forwardPE, finviz: fv(finviz?.forwardPe) }, { today }),
    beta: canonical("beta", { yahoo: unwrap(sd.beta) ?? unwrap(ks.beta), finnhub: finnhub?.beta, finviz: fv(finviz?.beta) }, { today }),
    evEbitda: canonical("evEbitda", { yahoo: unwrap(ks.enterpriseToEbitda), finnhub: finnhub?.evEbitda }, { today }),
    dividendYield: canonical("dividendYield", { yahoo: unwrap(sd.dividendYield), finnhub: finite(finnhub?.dividendYield) != null ? finnhub.dividendYield / 100 : null, finviz: fv(finite(finviz?.dividendYield) != null ? finviz.dividendYield / 100 : null) }, { today }),
    target: canonical("target", { yahoo: unwrap(fd.targetMeanPrice), finviz: fv(finviz?.targetPrice) }, { today }),
    peg: canonical("peg", { computed: own, yahoo: unwrap(ks.pegRatio), finviz: fv(finviz?.peg) }, { today }),
    fcfYield: canonical("fcfYield", { sec: fcfSecYield, yahoo: yahooFcfYield }, { today }),
    earningsDate: canonical("earningsDate", { yahoo: nextEarn, finviz: fv(finviz?.earningsDate) }, { today }),
  };
}

module.exports = { canonical, researchCanonical, fcfYield, peg, nextYearGrowth, pegFromSummary, yahooPe, isoDate, SPEC };
