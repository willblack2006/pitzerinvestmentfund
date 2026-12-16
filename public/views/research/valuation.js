import { differMarker } from "../../ui/canonical.js";
import { readDcfState, changedInputs, dcfHash } from "../../ui/dcfState.js";
import { el, esc, api, fmtUSD, fmtMoneyCompact, fmtRatio, signed, fmtPct, icon, skeleton, errorState, bindRetry } from "../../shared.js";
import { term } from "../../glossary.js";
import { lineChart } from "../../charts.js";
import { timeChart } from "../../tvchart.js";
import { footballFieldHtml, wireFootballField } from "../../viz/footballField.js";

// ---- Peer comparison ----

// [key, label, format, higherIsCheaper?]: for valuation multiples, lower = cheaper.
const COLS = [
  ["marketCap", "Mkt cap", (v) => fmtMoneyCompact(v)],
  ["peTTM", "P/E", (v) => mult(v), true],
  ["forwardPE", "Fwd P/E", (v) => mult(v), true],
  ["evEbitda", "EV/EBITDA", (v) => mult(v), true],
  ["psTTM", "P/S", (v) => mult(v), true],
  ["pfcf", "P/FCF", (v) => mult(v), true],
  ["grossMargin", "Gross margin", (v) => pctPts(v)],
  ["operatingMargin", "Op margin", (v) => pctPts(v)],
  ["roe", "ROE", (v) => pctPts(v)],
  ["revenueGrowth", "Rev growth", (v) => pctPts(v)],
  ["return1Y", "1Y return", (v) => pctPts(v)],
];
// Glossary entry for each column header, where one exists.
const COL_TERM = { peTTM: "peRatio", forwardPE: "peRatio", evEbitda: "evEbitda", psTTM: "priceToSales", pfcf: "pfcf", roe: "roe" };
const mult = (v) => (v === null || v === undefined || !Number.isFinite(v) || v <= 0 ? "—" : `${v.toFixed(1)}×`);
const pctPts = (v) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : `${v.toFixed(1)}%`);

let extraPeers = [];

async function loadComps(symbol, peers) {
  const box = el("compsBody");
  box.innerHTML = skeleton("rows", { rows: 5, label: "Pulling peer metrics" });
  let data;
  try {
    data = await api(`/api/research/${encodeURIComponent(symbol)}/comps${extraPeers.length ? `?add=${extraPeers.join(",")}` : ""}`);
  } catch (err) {
    box.innerHTML = errorState({ title: "Couldn't load comparisons.", detail: err.message, retryId: "load" });
    bindRetry(box, "load", () => loadComps(symbol, peers));
    return;
  }
  if (data.keyMissing) {
    box.innerHTML = `<p class="muted">Peer comparisons need a Finnhub API key on the server.</p>`;
    return;
  }
  const self = data.rows.find((r) => r.symbol === symbol);
  const vsMedian = (key, cheap) => {
    const a = self?.[key], m = data.peerMedian[key];
    if (!Number.isFinite(a) || !Number.isFinite(m) || m === 0 || (cheap && (a <= 0 || m <= 0))) return "—";
    const d = (a / m - 1) * 100;
    if (cheap) return `<span>${d > 0 ? "+" : ""}${d.toFixed(0)}% ${d > 0 ? "premium" : "discount"}</span>`;
    return `${(a - m) >= 0 ? "+" : ""}${(a - m).toFixed(1)} pts`;
  };
  // One-click suggestions: the company's own peers that aren't in the table yet.
  const inTable = new Set(data.rows.map((r) => r.symbol));
  const suggestions = (peers || []).filter((p) => !inTable.has(p) && !extraPeers.includes(p)).slice(0, 5);
  box.innerHTML = `
    <div class="table-scroll">
      <table class="comps-table table-sticky-first">
        <caption class="sr-only">${esc(symbol)} compared with peers (trailing twelve months)</caption>
        <thead><tr><th scope="col" class="left">Company</th>${COLS.map(([k, l]) => `<th scope="col" class="num">${COL_TERM[k] ? term(COL_TERM[k], l) : l}</th>`).join("")}</tr></thead>
        <tbody>
          ${data.rows.map((r) => `
            <tr class="${r.symbol === symbol ? "row-self" : ""}">
              <th scope="row" class="left"><a class="symbol-cell" href="#/research/${encodeURIComponent(r.symbol)}/valuation">${esc(r.symbol)}</a></th>
              ${COLS.map(([k, , f]) => `<td class="num">${r.error ? "—" : f(r[k])}</td>`).join("")}
            </tr>`).join("")}
          <tr class="row-median"><th scope="row" class="left">Peer median</th>${COLS.map(([k, , f]) => `<td class="num">${f(data.peerMedian[k])}</td>`).join("")}</tr>
          <tr class="row-vs"><th scope="row" class="left">${esc(symbol)} vs median</th>${COLS.map(([k, , , cheap]) => `<td class="num small">${k === "marketCap" ? "" : vsMedian(k, cheap)}</td>`).join("")}</tr>
        </tbody>
      </table>
    </div>
    <form class="inline-form" id="addPeerForm">
      <label for="addPeer">Add a company to compare</label>
      <input id="addPeer" data-ticker data-ticker-go placeholder="Ticker" maxlength="10" autocomplete="off" />
      <button class="btn btn-ghost btn-sm">Add</button>
      ${extraPeers.length ? `<button type="button" class="btn-link small" id="resetPeers">Reset to default peers</button>` : ""}
    </form>
    ${suggestions.length ? `<div class="peer-suggest" role="group" aria-label="Suggested peers to add"><span class="muted small">Suggestions</span>${suggestions.map((p) => `<button type="button" class="chip" data-add-peer="${esc(p)}">${icon("plus", { size: 12 })} ${esc(p)}</button>`).join("")}</div>` : ""}
    <p class="muted small">A premium can be justified by faster growth or higher margins. Compare the right-hand columns before calling it expensive.</p>`;
  el("addPeerForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const s = el("addPeer").value.trim().toUpperCase();
    if (/^[A-Z0-9.\-]{1,10}$/.test(s) && !extraPeers.includes(s)) {
      extraPeers.push(s);
      loadComps(symbol, peers);
    }
  });
  box.querySelectorAll("[data-add-peer]").forEach((b) => b.addEventListener("click", () => {
    extraPeers.push(b.dataset.addPeer);
    loadComps(symbol, peers);
  }));
  el("resetPeers")?.addEventListener("click", () => { extraPeers = []; loadComps(symbol, peers); });
}

// ---- DCF workbench ----

// Two-stage DCF: `g` for years 1 to 5, linear fade to terminal growth over years 6 to 10.
function dcfValue({ fcf, g, gT, r, shares, netCash }) {
  // Same guards as lib/dcf.js: a negative or zero FCF or no share count gives no value, not a negative one.
  if (!(r > gT) || !(fcf > 0) || !(shares > 0)) return null;
  let pv = 0, cf = fcf;
  for (let t = 1; t <= 10; t++) {
    const gt = t <= 5 ? g : g + ((gT - g) * (t - 5)) / 5;
    cf *= 1 + gt;
    pv += cf / Math.pow(1 + r, t);
  }
  const tv = (cf * (1 + gT)) / (r - gT);
  pv += tv / Math.pow(1 + r, 10);
  return { perShare: (pv + netCash) / shares, terminalShare: tv / Math.pow(1 + r, 10) / pv };
}

// Reverse DCF: what years 1 to 5 growth does today's price imply?
function impliedGrowth(params, price) {
  let lo = -0.5, hi = 1.5;
  const f = (g) => dcfValue({ ...params, g })?.perShare ?? NaN;
  if (!(f(lo) < price && f(hi) > price)) return null;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) < price) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

function dcfPanel(symbol, data, price) {
  const d = data.analysis?.dcf;
  if (!d || !d.fcf) return `<p class="muted">Not enough cash-flow history in SEC filings to build a DCF for ${esc(symbol)}.</p>`;
  if (!(d.shares > 0)) return `<p class="muted">No usable share count in SEC filings for ${esc(symbol)}, so a per-share DCF can't be built.</p>`;
  const analystGrowth = data.street?.estimates?.find((e) => e.period === "+1y")?.growth;
  const defaultG = Math.max(-0.05, Math.min(0.25, analystGrowth ?? d.revenueCagr ?? 0.06));
  const netCash = (d.cash || 0) - (d.debt || 0);
  return `
    <form id="dcfForm" class="dcf-grid" novalidate>
      <fieldset>
        <legend>Assumptions</legend>
        <label>Starting free cash flow
          <select id="dcfBase">
            <option value="${d.fcf}">Last fiscal year: ${fmtMoneyCompact(d.fcf)}</option>
            ${d.fcfTtm != null && d.fcfTtmEnd !== d.fiscalYearEnd ? `<option value="${d.fcfTtm}">Trailing 12 months to ${esc(d.fcfTtmEnd)}: ${fmtMoneyCompact(d.fcfTtm)}</option>` : ""}
            ${d.fcfAvg3 ? `<option value="${d.fcfAvg3}">3-year average: ${fmtMoneyCompact(d.fcfAvg3)}</option>` : ""}
          </select>
        </label>
        <label>Growth, years 1 to 5 (%)
          <input id="dcfG" type="number" step="0.5" value="${(defaultG * 100).toFixed(1)}" inputmode="decimal" />
          <span class="field-hint">${analystGrowth != null ? `Analysts expect ${(analystGrowth * 100).toFixed(1)}% EPS growth next year. ` : ""}${d.revenueCagr != null ? `Revenue grew ${(d.revenueCagr * 100).toFixed(1)}%/yr historically.` : ""}</span>
        </label>
        <label for="dcfGT"><span>${term("terminalGrowth", "Terminal growth (%)")}</span>
          <input id="dcfGT" type="number" step="0.25" value="2.5" inputmode="decimal" />
          <span class="field-hint">Long-run growth after year 10; usually 2 to 3% (≈ GDP).</span>
        </label>
        <label for="dcfR"><span>${term("wacc", "Discount rate / WACC (%)")}</span>
          <input id="dcfR" type="number" step="0.25" value="9" inputmode="decimal" />
          <span class="field-hint">Your required return. ~8 to 10% for large caps, higher for small or risky firms.</span>
        </label>
        <p class="small"><span id="dcfChanged" class="badge badge-warn dcf-changed" hidden></span> <button type="button" class="btn-link small" id="dcfReset" hidden>Reset to filings default</button></p>
        <p class="muted small">Net cash ${fmtMoneyCompact(netCash)} · ${fmtMoneyCompact(d.shares).replace("$", "")} shares · FY ending ${esc(d.fiscalYearEnd)}</p>
      </fieldset>
      <div class="dcf-out" aria-live="polite">
        <div class="dcf-result">
          <span class="muted small">Intrinsic value per share</span>
          <strong id="dcfValue">—</strong>
          <span id="dcfUpside" class="small"></span>
        </div>
        <div class="dcf-result">
          <span class="muted small">Growth the market is pricing in (${term("reverseDcf", "reverse DCF")})</span>
          <strong id="dcfImplied">—</strong>
          <span class="small muted">per year for 5 years, at your discount rate</span>
        </div>
        <p id="dcfTerminal" class="muted small"></p>
        <div class="table-scroll">
          <table class="mini-table sens-table" id="dcfSens"><caption class="cap">Sensitivity: value per share</caption></table>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" id="dcfToPitch">Use this value as a pitch target</button>
      </div>
    </form>`;
}

function wireDcf(symbol, data, price) {
  const d = data.analysis?.dcf;
  if (!d || !el("dcfForm")) return;
  const netCash = (d.cash || 0) - (d.debt || 0);
  const params = () => ({
    fcf: Number(el("dcfBase").value),
    g: Number(el("dcfG").value) / 100,
    gT: Number(el("dcfGT").value) / 100,
    r: Number(el("dcfR").value) / 100,
    shares: d.shares,
    netCash,
  });
  const fields = { fcf: "dcfBase", g: "dcfG", gT: "dcfGT", r: "dcfR" };
  const defaults = Object.fromEntries(Object.entries(fields).map(([k, id]) => [k, el(id).value]));
  for (const [k, v] of Object.entries(readDcfState(location.hash))) el(fields[k]).value = v;
  if (!el("dcfBase").value) el("dcfBase").value = defaults.fcf;   // a shared fcf that matches no option
  const syncUrl = () => {
    const vals = Object.fromEntries(Object.entries(fields).map(([k, id]) => [k, el(id).value]));
    const n = changedInputs(vals, defaults);
    el("dcfChanged").hidden = el("dcfReset").hidden = !n;
    el("dcfChanged").textContent = `${n} input${n === 1 ? "" : "s"} changed`;
    const next = dcfHash(location.hash, vals, defaults);
    if (next !== location.hash) history.replaceState(null, "", next);
  };
  el("dcfReset").addEventListener("click", () => { for (const [k, id] of Object.entries(fields)) el(id).value = defaults[k]; update(); });
  let last = null;
  const update = () => {
    syncUrl();
    const p = params();
    const v = dcfValue(p);
    last = v?.perShare ?? null;
    el("dcfValue").textContent = v ? fmtUSD(v.perShare) : !(p.fcf > 0) ? "Not meaningful (starting free cash flow is not positive)" : "Check inputs (discount rate must exceed terminal growth)";
    el("dcfUpside").innerHTML = v && price ? `${signed((v.perShare / price - 1) * 100, fmtPct((v.perShare / price - 1) * 100), { neutral: true })} vs ${fmtUSD(price)} today` : "";
    el("dcfTerminal").textContent = v ? `Terminal value is ${(v.terminalShare * 100).toFixed(0)}% of the total. ${v.terminalShare > 0.75 ? "The valuation rests heavily on the far future; be skeptical of precision." : "A reasonable share."}` : "";
    const ig = price ? impliedGrowth(p, price) : null;
    el("dcfImplied").textContent = ig === null ? "—" : `${(ig * 100).toFixed(1)}%`;
    const rs = [p.r - 0.02, p.r - 0.01, p.r, p.r + 0.01, p.r + 0.02];
    const gs = [p.gT - 0.01, p.gT - 0.005, p.gT, p.gT + 0.005, p.gT + 0.01];
    el("dcfSens").innerHTML = `<caption class="cap">Sensitivity: value per share (rows = discount rate, columns = terminal growth). + / − = more than 15% above / below today's price.</caption>
      <thead><tr><th scope="col">WACC \\ g</th>${gs.map((g) => `<th scope="col" class="num">${(g * 100).toFixed(1)}%</th>`).join("")}</tr></thead>
      <tbody>${rs.map((r) => `<tr><th scope="row">${(r * 100).toFixed(1)}%</th>${gs.map((g) => {
        const val = dcfValue({ ...p, r, gT: g })?.perShare;
        // Neutral marks, not green/red: a model value above the price isn't a buy call.
        const mark = val && price ? (val > price * 1.15 ? "above" : val < price * 0.85 ? "below" : "") : "";
        const center = r === p.r && g === p.gT ? " sens-center" : "";
        return `<td class="num${mark ? ` sens-${mark}` : ""}${center}">${val ? fmtUSD(val).replace(/\.\d+$/, "") : "—"}${mark ? ` <span aria-hidden="true">${mark === "above" ? "+" : "−"}</span><span class="sr-only">(${mark} today's price)</span>` : ""}</td>`;
      }).join("")}</tr>`).join("")}</tbody>`;
  };
  el("dcfForm").addEventListener("input", update);
  update();
  el("dcfToPitch").addEventListener("click", () => {
    // The pitch form asks the server to prefill from these inputs (target, valuation note, size, risks, links back here).
    const p = params();
    const q = new URLSearchParams({ from: "dcf", dcf: last ? last.toFixed(2) : "", fcf: p.fcf, g: p.g, gT: p.gT, r: p.r, shares: p.shares, netCash: p.netCash ?? 0 });
    location.hash = `#/pitches/new/${encodeURIComponent(symbol)}?${q}`;
  });
}

export async function render(c, { symbol, data, price, isFinancial }) {
  extraPeers = [];
  const ks = data.street?.keyStats || {};
  const cn = data.canonical || {};
  const evV = cn.evEbitda?.value ?? ks.evToEbitda, pegV = cn.peg?.value ?? ks.peg, fcfY = cn.fcfYield?.value;
  c.innerHTML = `
    <section class="summary" aria-label="Valuation multiples">
      <div class="stat"><div class="label">${term("evEbitda", "EV / EBITDA")}</div><div class="value">${mult(evV)}${differMarker(cn.evEbitda, (v) => v.toFixed(1))}</div></div>
      <div class="stat"><div class="label">${term("evRevenue", "EV / Revenue")}</div><div class="value">${mult(ks.evToRevenue)}</div></div>
      <div class="stat"><div class="label">${term("peg")}</div><div class="value">${Number.isFinite(pegV) ? pegV.toFixed(2) : "—"}${differMarker(cn.peg, (v) => v.toFixed(2))}</div><div class="sub">Trailing P/E ÷ next-year EPS growth in % (a rough comparison, not a fair-value line)</div></div>
      <div class="stat"><div class="label">${term("priceToBook", "Price / Book")}</div><div class="value">${mult(ks.priceToBook)}</div></div>
      <div class="stat"><div class="label">${term("fcfYield", "FCF yield")}</div><div class="value">${Number.isFinite(fcfY) ? fmtRatio(fcfY) : "—"}${differMarker(cn.fcfYield, (v) => fmtRatio(v))}</div><div class="sub">Free cash flow (trailing 12 months) / market cap</div></div>
    </section>
    <div class="tab-grid">
      <section class="panel span-full" aria-labelledby="ff-h">
        <div class="panel-head"><h3 id="ff-h">What it might be worth: every method side by side</h3><span class="muted small">Ranges per share against today's price</span></div>
        <div id="ffBody">${skeleton("rows", { rows: 5, label: "Lining up valuation ranges" })}</div>
      </section>
      <section class="panel span-full" aria-labelledby="bands-h">
        <div class="panel-head"><h3 id="bands-h">Price against its usual multiples</h3>
          <div class="rv-seg" role="group" aria-label="Multiple"><button type="button" class="rv-seg-btn" data-band="pe" aria-pressed="true">P/E</button><button type="button" class="rv-seg-btn" data-band="evEbitda" aria-pressed="false">EV/EBITDA</button></div>
        </div>
        <div id="bandsBody">${skeleton("text", { rows: 3, label: "Loading five years of multiples" })}</div>
      </section>
      <section class="panel span-full" aria-labelledby="comps-h">
        <div class="panel-head"><h3 id="comps-h">Peer comparison</h3><span class="muted small">Trailing twelve months · Finnhub</span></div>
        <div id="compsBody"></div>
      </section>
      <section class="panel span-full" aria-labelledby="peh-h">
        <div class="panel-head"><h3 id="peh-h">P/E against its own history</h3><span class="muted small">Weekly price ÷ trailing 12-month EPS known at the time</span></div>
        <div id="peHistBody">${skeleton("text", { rows: 3, label: "Loading P/E history" })}</div>
      </section>
      <section class="panel span-full" aria-labelledby="dcf-h">
        <div class="panel-head"><h3 id="dcf-h">Discounted cash flow</h3><span class="muted small">Prefilled from SEC filings. Change any assumption</span></div>
        ${isFinancial ? `<p class="notice small">DCFs on free cash flow don't work for banks and insurers (deposits and float distort cash flow). Use P/B and ROE from the peer table instead.</p>` : dcfPanel(symbol, data, price)}
      </section>
    </div>`;
  if (!isFinancial) wireDcf(symbol, data, price);
  loadPeHistory(symbol);
  loadValuationViz(symbol);
  await loadComps(symbol, data.peers);
}

async function loadPeHistory(symbol) {
  const box = el("peHistBody");
  if (!box) return;
  let h;
  try {
    h = await api(`/api/research/${encodeURIComponent(symbol)}/pe-history`);
  } catch (err) {
    box.innerHTML = `<p class="muted">Couldn't load P/E history (${esc(err.message)}).</p>`;
    return;
  }
  if (!el("peHistBody")) return;
  if (!h.available) { box.innerHTML = `<p class="muted">${esc(h.reason || "No P/E history available.")}</p>`; return; }
  const s = h.summary;
  const x = (v) => (v === null || v === undefined ? "—" : `${v.toFixed(1)}×`);
  const pctile = s.percentile === null ? null : Math.round(s.percentile * 100);
  const read = s.current === null
    ? `Trailing earnings are negative right now, so there's no P/E to compare.`
    : `Trades at <strong>${x(s.current)}</strong> trailing earnings, ${pctile}% of the weeks since ${esc(s.from)} were cheaper. Its median over that time is ${x(s.median)} (middle half: ${x(s.p25)} to ${x(s.p75)}).`;
  box.innerHTML = `
    <p>${read}</p>
    <div class="chart-box chart-sm"><canvas id="peHistChart" role="img" aria-label="${esc(`${symbol} price to earnings ratio since ${s.from}: now ${x(s.current)}, median ${x(s.median)}, low ${x(s.min)}, high ${x(s.max)}.`)}"></canvas></div>
    <p class="muted small">Uses diluted EPS from SEC filings, counted from about 40 days after each quarter ends. Weeks with negative earnings or P/E above 150× are left out${s.coverage < 0.9 ? ` (${Math.round((1 - s.coverage) * 100)}% of weeks here)` : ""}. A company's own range isn't fair value: a business that changed (growth, margins, rates) can deserve a different multiple.</p>`;
  const pts = h.points;
  lineChart(el("peHistChart"), {
    labels: pts.map((p) => p.date),
    datasets: [
      { label: "P/E", data: pts.map((p) => p.pe), color: "--s1" },
      { label: "Median", data: pts.map(() => s.median), color: "--muted" },
    ],
    yFormat: (v) => `${Number(v).toFixed(0)}×`,
  });
}

// ---- Football field + multiple bands (WS10, GET /api/research/:symbol/valuation-viz) ----

const BAND_NAME = { pe: "P/E", evEbitda: "EV/EBITDA" };
async function loadValuationViz(symbol) {
  let v;
  try {
    v = await api(`/api/research/${encodeURIComponent(symbol)}/valuation-viz`);
  } catch (err) {
    for (const id of ["ffBody", "bandsBody"]) {
      const box = el(id);
      if (!box) continue;
      box.innerHTML = errorState({ title: "Couldn't load valuation charts.", detail: err.message, retryId: `vv-${id}` });
      bindRetry(box, `vv-${id}`, () => loadValuationViz(symbol));
    }
    return;
  }
  const ff = el("ffBody");
  if (!ff) return;
  ff.innerHTML = `${footballFieldHtml(v.football, { symbol })}
    <p class="muted small">Each bar is a range of value per share from one method; the line is today's price. Wide bars mean the method is unsure. When most bars sit above the price, the methods agree it looks cheap, and the reverse. None of these is a fair value on its own.</p>`;
  wireFootballField(v.football, { symbol });
  let which = v.bands?.pe ? "pe" : "evEbitda";
  const draw = () => {
    document.querySelectorAll("[data-band]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.band === which)));
    drawBands(symbol, v, which);
  };
  document.querySelectorAll("[data-band]").forEach((b) => b.addEventListener("click", () => { which = b.dataset.band; draw(); }));
  draw();
}

function drawBands(symbol, v, which) {
  const box = el("bandsBody");
  if (!box) return;
  const b = v.bands?.[which];
  const name = BAND_NAME[which];
  if (!b) {
    box.innerHTML = `<p class="muted">${esc(v.errors?.facts || `No ${name} history: needs at least half a year of positive ${which === "pe" ? "earnings" : "EBITDA"} in SEC filings and weekly prices.`)}</p>`;
    return;
  }
  const s = b.summary;
  const x = (n) => (n == null ? "—" : `${n.toFixed(1)}×`);
  const pct = s.percentile == null ? null : Math.round(s.percentile * 100);
  box.innerHTML = `
    <div class="kv-grid kv-4 rv-bands-kv">
      <div><span class="muted small">${name} now</span><strong>${x(s.current)}</strong></div>
      <div><span class="muted small">Five-year median</span><strong>${x(s.p50)}</strong></div>
      <div><span class="muted small">Usual range (10th to 90th)</span><strong>${x(s.p10)} to ${x(s.p90)}</strong></div>
      <div><span class="muted small">Cheaper than now</span><strong>${pct == null ? "—" : `${pct}% of weeks`}</strong></div>
    </div>
    <div class="chart-box"><div id="bandsChart" role="img" aria-label="${esc(`${symbol} weekly price since ${s.from} with the price it would have at its own ${name} 10th percentile, median and 90th percentile. ${name} now ${x(s.current)}, median ${x(s.p50)}.`)}"></div></div>
    <p class="muted small">The dashed lines are what the stock would cost at its own low, middle and high ${name} given the ${which === "pe" ? "trailing earnings" : "trailing EBITDA, debt and cash"} known each week (numbers count about 40 days after a quarter ends). Price near the top line means it is priced richly for its own history; near the bottom, cheaply. A business that changed can deserve a new range.</p>`;
  const pts = b.points;
  const times = pts.map((p) => p.date);
  timeChart(el("bandsChart"), {
    series: [
      { label: "Price", times, values: pts.map((p) => p.price), color: "--chart-line" },
      { label: `At ${x(s.p90)} (high)`, times, values: pts.map((p) => p.implied.p90), color: "--s2", dash: true },
      { label: `At ${x(s.p50)} (median)`, times, values: pts.map((p) => p.implied.p50), color: "--s3", dash: true },
      { label: `At ${x(s.p10)} (low)`, times, values: pts.map((p) => p.implied.p10), color: "--s4", dash: true },
    ],
    yFormat: (n) => (Math.abs(n) >= 100 ? `$${n.toFixed(0)}` : `$${n.toFixed(2)}`),
    caption: `${symbol} price and ${name} bands`,
  });
}
