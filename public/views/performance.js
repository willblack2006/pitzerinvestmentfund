import { copyLinkHtml, bindCopyLink, setView } from "../ui/table.js";
import { hashParts } from "../ui/tableData.js";
import { RANGES, resolveRange, sliceRebased, plainReading } from "../ui/perfKit.js";
import { staleLine } from "../ui/states.js";
import { el, esc, api, fmtPct, fmtSignedRatio, fmtRatio, fmtUSD, signed, pageHead, loading, subTabs, benchmarkPresets, benchmarkPicker, wireBenchmarkPicker, setPref, benchParam, errorState, bindRetry } from "../shared.js";
import { lineChart, barChart, destroyAll } from "../charts.js";
import { explainBtn, wireExplain } from "../ui/explain.js";
import { PORTFOLIO_TABS } from "./portfolioTabs.js";
import { term } from "../glossary.js";
import { sharpeValue, rfLabel } from "../riskFree.js";
import { mountPerformanceExtras } from "./performanceExtras.js";

// Server stats can be null (e.g. a flat price series has no volatility); never call toFixed on them.
const f2 = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : "—");

export const title = "Performance";

const pct = (v) => (Number.isFinite(v) ? signed(v, fmtSignedRatio(v, 2)) : "—");

// Correlation heatmap as an accessible table (color + the number itself).
function heatmap(corr) {
  if (!corr) return `<p class="muted">Not enough overlapping price history.</p>`;
  const color = (v) => {
    const a = Math.min(1, Math.abs(v));
    return v >= 0 ? `color-mix(in srgb, var(--heat-pos) ${Math.round(a * 85)}%, transparent)` : `color-mix(in srgb, var(--heat-neg) ${Math.round(a * 85)}%, transparent)`;
  };
  return `
    <div class="table-scroll">
      <table class="heatmap">
        <caption class="sr-only">Correlation of daily returns between the largest holdings, ${esc(corr.start)} to ${esc(corr.end)}</caption>
        <thead><tr><th scope="col"><span class="sr-only">Holding</span></th>${corr.symbols.map((s) => `<th scope="col">${esc(s)}</th>`).join("")}</tr></thead>
        <tbody>${corr.symbols.map((a, i) => `<tr><th scope="row">${esc(a)}</th>${corr.matrix[i].map((v, j) => `<td style="background:${i === j ? "transparent" : color(v)}" class="${i === j ? "diag" : "heat-link"}" ${i === j ? "" : `data-pair="${esc(a)},${esc(corr.symbols[j])}" title="${esc(a)} / ${esc(corr.symbols[j])}: ${v.toFixed(2)} correlation of daily returns, ${esc(corr.start)} to ${esc(corr.end)}. Click to compare." tabindex="0"`}>${i === j ? "—" : v.toFixed(2)}</td>`).join("")}</tr>`).join("")}</tbody>
      </table>
    </div>
    <p class="muted small">Values near 1 move together (less diversification). Pairs above 0.7 are effectively the same bet.</p>`;
}


export async function mount(container) {
  wireExplain();
  destroyAll();
  const urlBench = hashParts(location.hash).params.get("benchmark");   // #/performance?benchmark=QQQ opens that comparison
  if (urlBench) setPref("benchmark", urlBench);
  container.innerHTML = subTabs(PORTFOLIO_TABS, "#/performance") + loading("Rebuilding a year of portfolio history… (first load can take ~20 seconds)");
  let d, presets;
  try {
    [d, presets] = await Promise.all([
      api(`/api/portfolio/performance${benchParam()}`),
      benchmarkPresets(),
    ]);
  } catch (err) {
    container.innerHTML = subTabs(PORTFOLIO_TABS, "#/performance") + pageHead("Performance") + errorState({ title: "Couldn't load performance.", detail: err.message, retryId: "page" });
    bindRetry(container, "page", () => mount(container));
    return;
  }
  const view = hashParts(location.hash).params;
  const rv = { range: view.get("range") || "all", from: view.get("from") || "", to: view.get("to") || "", bench: view.get("bench") !== "0" };
  const rb = resolveRange(rv, d.backtest?.end);
  const b = d.backtest;
  const twr = d.ledger.twr;
  const highCorr = [];
  if (d.correlation) d.correlation.symbols.forEach((a, i) => d.correlation.symbols.forEach((s, j) => { if (j > i && d.correlation.matrix[i][j] > 0.7) highCorr.push(`${a}/${s}`); }));

  container.innerHTML = `
    ${subTabs(PORTFOLIO_TABS, "#/performance")}
    ${pageHead("Performance & risk", `How the fund's current holdings have performed against <strong>${esc(d.benchmarkLabel)}</strong>, and where the risk is concentrated.`,
      `${benchmarkPicker("perfBench", d.benchmarkValue, presets, { label: "Compare with" })}
       ${copyLinkHtml()}
       ${d.benchmarkValue !== d.fundBenchmark ? `<button type="button" class="btn-link small" id="resetBench">Use the fund's benchmark</button>` : ""}`)}

    ${staleLine(d)}
    <div id="trustStrip"></div>
    <div class="range-bar" role="group" aria-label="Date range for the charts">
      <span class="muted small">Range</span>
      <div class="seg seg-sm">${RANGES.map(([k, l]) => `<button type="button" class="seg-btn" data-range="${k}" aria-pressed="${!rb.custom && rv.range === k}">${l}</button>`).join("")}</div>
      <label class="small">From <input type="date" id="rangeFrom" value="${esc(rv.from)}" /></label>
      <label class="small">to <input type="date" id="rangeTo" value="${esc(rv.to)}" /></label>
      <label class="check small"><input type="checkbox" id="benchToggle" ${rv.bench ? "checked" : ""} /> Show ${esc(d.benchmark)}</label>
    </div>
    ${b ? `
    <section class="summary" aria-label="One-year statistics">
      <div class="stat stat-lg"><div class="label">Fund on today's holdings, past year</div><div class="value">${pct(b.totalReturn)}</div><div class="sub">${esc(d.benchmark)} ${pct(b.benchReturn)} · <strong>${pct(b.totalReturn - b.benchReturn)}</strong> vs benchmark ${explainBtn("excess", [["Fund", pct(b.totalReturn)], [d.benchmark, pct(b.benchReturn)]])}</div><div class="muted small perf-reading">${esc(plainReading("excess", b, d.benchmark))}</div></div>
      <div class="stat"><div class="label">${term("beta")}</div><div class="value">${f2(b.beta, 2)}</div><div class="sub">${b.beta > 1.1 ? "More volatile than the market" : b.beta < 0.9 ? "Less volatile than the market" : "In line with the market"}</div><div class="muted small perf-reading">${esc(plainReading("beta", b, "the market"))}</div></div>
      <div class="stat"><div class="label">${term("volatility")}</div><div class="value">${fmtRatio(b.volatility, 0)}</div><div class="sub">${esc(d.benchmark)} ${fmtRatio(b.benchVolatility, 0)}</div><div class="muted small perf-reading">${esc(plainReading("volatility", b, d.benchmark))}</div></div>
      <div class="stat"><div class="label">${term("sharpe", "Sharpe")}</div><div class="value">${sharpeValue(b.sharpe)}</div><div class="sub">${esc(rfLabel(b.sharpe))} · ${term("informationRatio", "Info ratio")} ${f2(b.informationRatio, 2)}</div><div class="muted small perf-reading">${esc(plainReading("sharpe", b))}</div></div>
      <div class="stat"><div class="label">${term("maxDrawdown")}</div><div class="value">${pct(b.maxDrawdown)}</div><div class="sub">${esc(b.drawdownPeak)} → ${esc(b.drawdownTrough)}</div><div class="muted small perf-reading">${esc(plainReading("maxDrawdown", b))}</div></div>
    </section>
    <p class="muted small">Basis: ${esc(d.basis?.label || "whole fund incl. cash")} (cash earns 0 and dilutes moves, as it does on Risk and the Fund summary). Holdings and ${esc(d.benchmark)} are both total return (dividends reinvested).${d.basis?.returns === "raw" ? ` No adjusted prices for ${esc((d.basis.rawSymbols || []).join(", "))}, so ${(d.basis.rawSymbols || []).length === 1 ? "it uses" : "they use"} plain closes (dividends left out).` : ""}</p>` : ""}

    <div class="tab-grid">
      <section class="panel span-full" aria-labelledby="bt-h">
        <div class="panel-head"><h3 id="bt-h">Current holdings vs ${esc(d.benchmark)}</h3><span class="muted small">Today's share counts priced over the past year, rebased to 100</span></div>
        ${b ? `<div class="chart-box"><canvas id="btChart" role="img" aria-label="${esc(`Current holdings returned ${(b.totalReturn * 100).toFixed(1)}% vs ${d.benchmark} ${(b.benchReturn * 100).toFixed(1)}% from ${b.start} to ${b.end}.`)}"></canvas></div>
          <p class="muted small">This shows how what we own <em>now</em> has behaved: not the fund's actual historical return, which depends on when trades happened. ${d.holdingsCovered < d.holdingsTotal ? `${d.holdingsTotal - d.holdingsCovered} holdings without price history are excluded.` : ""}</p>`
          : `<p class="muted">Not enough price history.</p>`}
      </section>

      <section class="panel span-full" aria-labelledby="twr-h">
        <div class="panel-head"><h3 id="twr-h">Fund return (time-weighted)</h3><span class="muted small">From daily valuation snapshots + the transaction ledger · total return (dividends land in cash)</span></div>
        ${twr ? `
          <div class="kv-grid kv-4">
            <div><span class="muted small">${term("twr", "Fund (TWR)")}${explainBtn("twr", [["Since", twr.series[0].date], ["Fund", pct(twr.totalReturn)], ["Snapshots", String(twr.series.length)]])}</span><strong>${pct(twr.totalReturn)}</strong></div>
            <div><span class="muted small">${esc(d.benchmark)}${twr.benchStart && twr.benchStart !== twr.series[0].date ? ` since ${esc(twr.benchStart)}` : ""}</span><strong>${pct(twr.benchReturn)}</strong>${twr.benchStart && twr.benchStart !== twr.series[0].date ? `<span class="muted small">Fund over the same dates: ${pct(twr.fundReturnSinceBenchStart)}</span>` : ""}</div>
            <div><span class="muted small">Realized gains</span><strong>${fmtUSD(d.ledger.realizedGains)}</strong></div>
            <div><span class="muted small">Dividends received</span><strong>${fmtUSD(d.ledger.dividends)}</strong></div>
          </div>
          <p class="muted small">Cash flows are treated as arriving at the end of their day: a deposit or trade dated on a snapshot day is taken out of that day's change. ${esc(d.benchmark)} uses adjusted closes, so both sides include dividends.</p>
          <div class="chart-box chart-sm"><canvas id="twrChart" role="img" aria-label="${esc(`Fund time-weighted return ${(twr.totalReturn * 100).toFixed(1)}% since ${twr.series[0].date}.`)}"></canvas></div>`
          : `<p class="muted">Building history: ${d.ledger.snapshots} daily snapshot${d.ledger.snapshots === 1 ? "" : "s"} so far. The server records one each weekday after the close; real time-weighted returns (the number to report to the board) appear once two exist. Record trades and cash movements under <a href="#/transactions">Transactions</a> so deposits don't count as gains.</p>`}
      </section>

      <section class="panel span-2" aria-labelledby="contrib-h">
        <div class="panel-head"><h3 id="contrib-h">What drove the return</h3><span class="muted small">${term("contribution")} = dollar change ÷ starting fund value incl. cash, to ${esc(b?.end || "the series end")}; adds up to the fund's return</span></div>
        <div class="chart-box chart-tall"><canvas id="contribChart" role="img" aria-label="${esc(`Top contributors: ${d.contributions.slice(0, 3).map((c) => `${c.symbol} ${(c.contribution * 100).toFixed(1)} points`).join(", ")}. Biggest detractors: ${d.contributions.slice(-3).reverse().map((c) => `${c.symbol} ${(c.contribution * 100).toFixed(1)} points`).join(", ")}.`)}"></canvas></div>
      </section>
      <section class="panel" aria-labelledby="corr-sum-h">
        <h3 id="corr-sum-h">Diversification check</h3>
        ${highCorr.length ? `<p class="small">These pairs among the largest holdings move almost in lockstep (correlation &gt; 0.7):</p><ul class="link-list small">${highCorr.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : `<p class="small">No pair among the 12 largest holdings has a correlation above 0.7. Reasonably diversified.</p>`}
        <p class="muted small">Beta ${b ? f2(b.beta, 2) : "—"} means a 10% market drop would typically move the portfolio about ${b ? f2(b.beta * 10, 0) : "—"}%.</p>
      </section>

      <section class="panel span-full" aria-labelledby="corr-h">
        <div class="panel-head"><h3 id="corr-h">${term("correlation")} between the 12 largest holdings</h3></div>
        ${heatmap(d.correlation)}
      </section>
    </div>
    <div class="tab-grid" id="perfExtras"></div>`;
  import("../ui/trust.js").then((m) => m.mountTrustStrip(container.querySelector("#trustStrip"), api, ["prices", "nav", "factors"])).catch(() => {});
  mountPerformanceExtras(el("perfExtras"));

  // Your pick is saved as your default "Compare with" everywhere (Allocation, Risk, Backtester…).
  bindCopyLink(container);
  wireBenchmarkPicker("perfBench", async (v) => { setView({ benchmark: v }, {}); await setPref("benchmark", v); mount(container); });
  el("resetBench")?.addEventListener("click", async () => { setView({ benchmark: null }, {}); await setPref("benchmark", null); mount(container); });

  const goView = (patch) => { setView({ range: null, from: null, to: null, bench: null, ...patch }, {}); mount(container); };
  container.querySelectorAll("[data-range]").forEach((x) => x.addEventListener("click", () => goView({ range: x.dataset.range === "all" ? null : x.dataset.range, bench: rv.bench ? null : "0" })));
  const custom = () => goView({ from: el("rangeFrom").value || null, to: el("rangeTo").value || null, bench: rv.bench ? null : "0" });
  el("rangeFrom")?.addEventListener("change", custom);
  el("rangeTo")?.addEventListener("change", custom);
  el("benchToggle")?.addEventListener("change", (e) => goView({ range: rv.range === "all" ? null : rv.range, from: rv.from || null, to: rv.to || null, bench: e.target.checked ? null : "0" }));
  container.querySelector(".heatmap")?.addEventListener("click", (e) => { const p = e.target.closest("[data-pair]")?.dataset.pair; if (p) location.hash = `#/compare/${p}`; });
  container.querySelector(".heatmap")?.addEventListener("keydown", (e) => { const p = e.key === "Enter" && e.target.closest("[data-pair]")?.dataset.pair; if (p) location.hash = `#/compare/${p}`; });

  if (b) {
    const cut = sliceRebased(b.series.dates, [b.series.asset, b.series.bench], rb);
    lineChart(el("btChart"), {
      labels: cut.dates,
      datasets: [
        { label: "Current holdings", data: cut.series[0], color: "--s1" },
        ...(rv.bench ? [{ label: d.benchmark, data: cut.series[1], color: "--s2", dash: [5, 4] }] : []),
      ],
      yFormat: (v) => Number(v).toFixed(0),
    });
  }
  if (twr) {
    const tc = sliceRebased(twr.series.map((s) => s.date), [twr.series.map((s) => s.index), twr.series.map((s) => s.bench)], rb, twr.series[0]?.index || 100);
    lineChart(el("twrChart"), {
      labels: tc.dates,
      datasets: [
        { label: "Fund", data: tc.series[0], color: "--s1" },
        ...(rv.bench ? [{ label: d.benchmark, data: tc.series[1], color: "--s2", dash: [5, 4] }] : []),
      ],
      yFormat: (v) => Number(v).toFixed(1),
    });
  }
  const contrib = [...d.contributions.slice(0, 8), ...d.contributions.slice(-6)].filter((x, i, a) => a.indexOf(x) === i);
  barChart(el("contribChart"), {
    labels: contrib.map((x) => x.symbol),
    datasets: [{ label: "Contribution (pts)", data: contrib.map((x) => x.contribution * 100), colors: contrib.map((x) => (x.contribution >= 0 ? "--green" : "--red")) }],
    yFormat: (v) => `${Number(v).toFixed(1)}`,
    legend: false,
    horizontal: true,
    onClick: (sym) => { location.hash = `#/research/${encodeURIComponent(sym)}`; },
  });
}
