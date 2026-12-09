// FD-3: Fama-French factor regression of the fund's returns. Pure math plus the DB read; the factor data
// is cached by lib/collectors/frenchFactors.js (Ken French's free data library). Fund returns come from the
// shared time-weighted series (lib/portfolio.twr over nav_history), the same one Reports and Performance use.
const zlib = require("zlib");

const MIN_OBS = 30;
const URLS = {
  ff3: "https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp/F-F_Research_Data_Factors_daily_CSV.zip",
  mom: "https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp/F-F_Momentum_Factor_daily_CSV.zip",
};

// First file of a zip as a Buffer (stored or deflated), read through the central directory. No dependency.
function unzipFirst(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("Not a zip file.");
  const cd = buf.readUInt32LE(eocd + 16);
  if (buf.readUInt32LE(cd) !== 0x02014b50) throw new Error("Bad zip directory.");
  const method = buf.readUInt16LE(cd + 10), csize = buf.readUInt32LE(cd + 20), lho = buf.readUInt32LE(cd + 42);
  const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
  const data = buf.subarray(start, start + csize);
  if (method === 0) return Buffer.from(data);
  if (method === 8) return zlib.inflateRawSync(data);
  throw new Error(`Unsupported zip method ${method}.`);
}

// Ken French daily CSV text -> rows [{ day, values: number[] }] (values in percent), for `names` columns in order.
// Preamble and copyright lines are skipped: a data line starts with an 8-digit date.
function parseFrenchCsv(text, ncols) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*(\d{4})(\d{2})(\d{2})\s*,(.*)$/.exec(line);
    if (!m) continue;
    const vals = m[4].split(",").map((x) => Number(x.trim()));
    if (vals.length < ncols || vals.slice(0, ncols).some((v) => !Number.isFinite(v) || v <= -99)) continue; // -99.99 is their blank
    out.push({ day: `${m[1]}-${m[2]}-${m[3]}`, values: vals.slice(0, ncols) });
  }
  return out;
}

// Ordinary least squares with an intercept. X rows are arrays of regressors. Returns null when singular.
function ols(y, X) {
  const n = y.length, k = (X[0]?.length || 0) + 1;
  if (n <= k) return null;
  const A = Array.from({ length: k }, () => new Array(k + 1).fill(0));
  for (let i = 0; i < n; i++) {
    const row = [1, ...X[i]];
    for (let a = 0; a < k; a++) { for (let b = 0; b < k; b++) A[a][b] += row[a] * row[b]; A[a][k] += row[a] * y[i]; }
  }
  const inv = invert(A.map((r) => r.slice(0, k)));
  if (!inv) return null;
  const beta = inv.map((r) => r.reduce((s, v, j) => s + v * A[j][k], 0));
  let sse = 0, sst = 0;
  const my = y.reduce((s, v) => s + v, 0) / n;
  for (let i = 0; i < n; i++) {
    const fit = beta[0] + X[i].reduce((s, v, j) => s + v * beta[j + 1], 0);
    sse += (y[i] - fit) ** 2; sst += (y[i] - my) ** 2;
  }
  const s2 = sse / (n - k);
  const se = inv.map((r, i) => Math.sqrt(Math.max(0, r[i] * s2)));
  return { beta, se, t: beta.map((b, i) => (se[i] > 0 ? b / se[i] : null)), r2: sst > 0 ? 1 - sse / sst : null, n };
}
function invert(M) {
  const n = M.length, A = M.map((r, i) => [...r, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) return null;
    [A[c], A[p]] = [A[p], A[c]];
    const d = A[c][c];
    for (let j = 0; j < 2 * n; j++) A[c][j] /= d;
    for (let r = 0; r < n; r++) if (r !== c) { const f = A[r][c]; if (f) for (let j = 0; j < 2 * n; j++) A[r][j] -= f * A[c][j]; }
  }
  return A.map((r) => r.slice(n));
}

// fundSeries: [{ date, index }] ascending (portfolio.twr series). factors: [{ day, mkt_rf, smb, hml, rf, mom }] in percent.
// Each fund return spans (previous snapshot date, this date]; factor returns are compounded over the same span.
// Snapshots after the last factor day are left out. Returns { ok:false, reason } or the fit.
function regress(fundSeries, factors, { momentum = true } = {}) {
  const f = [...factors].sort((a, b) => (a.day < b.day ? -1 : 1));
  const lastFactor = f.at(-1)?.day || null;
  if (!f.length) return { ok: false, reason: "No factor data stored yet. The Ken French collector has not run." };
  const useMom = momentum && f.every((x) => x.mom != null);
  const y = [], X = [], spans = [];
  let dropped = 0;
  for (let i = 1; i < fundSeries.length; i++) {
    const a = fundSeries[i - 1], b = fundSeries[i];
    if (b.date > lastFactor) { dropped++; continue; }
    const win = f.filter((x) => x.day > a.date && x.day <= b.date);
    if (!win.length) continue;
    const comp = (key) => win.reduce((p, x) => p * (1 + (x[key] ?? 0) / 100), 1) - 1;
    const rf = comp("rf");
    y.push(b.index / a.index - 1 - rf);
    X.push([(win.reduce((p, x) => p * (1 + (x.mkt_rf + x.rf) / 100), 1) - 1 - rf), comp("smb"), comp("hml"), ...(useMom ? [comp("mom")] : [])]);
    spans.push(win.length);
  }
  const base = { window: { from: fundSeries[0]?.date || null, to: fundSeries.at(-1)?.date || null, factorsThrough: lastFactor }, observations: y.length, droppedAfterFactorData: dropped };
  if (y.length < MIN_OBS) return { ok: false, ...base, reason: `Only ${y.length} usable return periods (need ${MIN_OBS}). The fund needs more valuation snapshots that the factor data covers${dropped ? `; ${dropped} are newer than the latest factor day (${lastFactor})` : ""}.` };
  const fit = ols(y, X);
  if (!fit) return { ok: false, ...base, reason: "The regression could not be solved (factors move together over this window)." };
  const names = ["Market", "Size (SMB)", "Value (HML)", ...(useMom ? ["Momentum"] : [])];
  const avgSpan = spans.reduce((s, v) => s + v, 0) / spans.length;
  const perYear = 252 / avgSpan;
  return {
    ok: true, ...base, model: useMom ? "Fama-French 3 factors plus momentum" : "Fama-French 3 factors", periodTradingDays: Math.round(avgSpan * 10) / 10,
    alpha: { perPeriod: fit.beta[0], annualized: fit.beta[0] * perYear, t: fit.t[0] },
    betas: names.map((name, i) => ({ name, beta: fit.beta[i + 1], t: fit.t[i + 1] })),
    r2: fit.r2,
  };
}

async function fundSeries({ from = null } = {}) {
  const adb = require("./db");
  const portfolio = require("./portfolio");
  const rows = await adb.many("SELECT date, totalValue, cash, netFlow FROM nav_history ORDER BY date");
  const t = portfolio.twr(from ? rows.filter((r) => r.date >= from) : rows);
  return t ? t.series.map((p) => ({ date: p.date, index: p.index })) : [];
}

async function loadFactors() {
  const adb = require("./db");
  const rows = await adb.many("SELECT day, series, mkt_rf, smb, hml, rf, mom, source, as_of FROM factor_returns ORDER BY day");
  const byDay = new Map();
  let asOf = null, source = null;
  for (const r of rows) {
    const d = byDay.get(r.day) || { day: r.day };
    if (r.series === "ff3") Object.assign(d, { mkt_rf: r.mkt_rf, smb: r.smb, hml: r.hml, rf: r.rf });
    if (r.series === "mom") d.mom = r.mom;
    byDay.set(r.day, d);
    if (!asOf || r.as_of > asOf) { asOf = r.as_of; source = r.source; }
  }
  const all = [...byDay.values()].filter((d) => d.mkt_rf != null);
  return { factors: all, asOf, source };
}

async function analyse({ from = null } = {}) {
  const [{ factors, asOf, source }, series] = await Promise.all([loadFactors(), fundSeries({ from })]);
  const out = series.length < 2 ? { ok: false, reason: "Fewer than two valuation snapshots, so there are no fund returns to regress.", observations: 0, window: { from: null, to: null } } : regress(series, factors);
  return { ...out, source: source || "Kenneth R. French Data Library", sourceUrl: "https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/data_library.html", asOf, units: "alpha is a return per period and per year; betas are plain loadings" };
}

module.exports = { URLS, MIN_OBS, unzipFirst, parseFrenchCsv, ols, regress, analyse, loadFactors, fundSeries };
