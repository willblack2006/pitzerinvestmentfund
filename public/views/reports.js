// #/reports (fund report), #/reports/pack (semester/annual pack), #/reports/position/:symbol (one-pager).
// Server data from /api/reports/*; the page is print-friendly (css/reports.css): use the browser's
// Print > Save as PDF. Missing data shows as missing, never as zero.
import { api, esc, pageHead, skeleton, errorState, bindRetry, fmtUSD, fmtRatio, fmtSignedRatio, fmtX, fmtMoneyCompact, fmtNum, emptyState } from "../shared.js";
import { sourceLine, fmtAsOf } from "../ui/states.js";

export const title = (p) => (p.symbol ? `${String(p.symbol).toUpperCase()} one-pager` : p.kind === "pack" ? "Review pack" : "Reports");

const DASH = "—";
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const PRESETS = [["3M", () => daysAgo(91)], ["6M", () => daysAgo(182)], ["1Y", () => daysAgo(365)], ["YTD", () => `${new Date().getFullYear()}-01-01`]];

const q = (period) => `from=${encodeURIComponent(period.from)}&to=${encodeURIComponent(period.to)}`;
function periodFromHash() {
  const sp = new URLSearchParams(String(location.hash).split("?")[1] || "");
  const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "");
  return { from: ok(sp.get("from")) ? sp.get("from") : daysAgo(90), to: ok(sp.get("to")) ? sp.get("to") : today() };
}
const pct = (v) => (v === null || v === undefined ? DASH : fmtRatio(v));
const spct = (v) => (v === null || v === undefined ? DASH : fmtSignedRatio(v));
const usd = (v) => (v === null || v === undefined ? DASH : fmtUSD(v));
const txt = (v) => (v === null || v === undefined || v === "" ? DASH : esc(v));
const day = (v) => (v ? esc(String(v).slice(0, 10)) : DASH);

function statValue(s) {
  const v = s.value;
  if (s.unit === "text") return esc(v);
  if (!Number.isFinite(Number(v))) return DASH;
  if (s.unit === "usd") return fmtMoneyCompact(Number(v));
  if (s.unit === "x") return fmtX(Number(v));
  if (s.unit === "pct") return `${Number(v).toFixed(1)}%`; // the universe stores percent points
  return fmtNum(Number(v));
}

function picker(period, kind) {
  return `<form class="rpt-pick no-print" id="rptForm" aria-label="Report period">
    <label>From <input type="date" name="from" value="${esc(period.from)}" /></label>
    <label>To <input type="date" name="to" value="${esc(period.to)}" /></label>
    <span class="rpt-presets">${PRESETS.map(([l]) => `<button type="button" class="btn btn-ghost btn-sm" data-preset="${l}">${l}</button>`).join("")}</span>
    <button class="btn btn-sm">Update</button>
    <button type="button" class="btn btn-ghost btn-sm" id="rptPrint">Print / save as PDF</button>
    ${kind === "fund" ? `<a class="btn btn-ghost btn-sm" id="rptCsv" href="/api/reports/fund.csv?${q(period)}" download>CSV</a>` : ""}
  </form>
  <p class="muted small no-print rpt-switch">${kind === "fund" ? `<a href="#/reports/pack?${q(period)}">Build the full review pack (report plus a one-pager for every holding)</a>` : `<a href="#/reports?${q(period)}">Back to the single report</a>`}</p>`;
}

function table(head, rows, empty) {
  if (!rows.length) return `<p class="muted">${esc(empty)}</p>`;
  return `<div class="table-scroll"><table class="mini-table rpt-table"><thead><tr>${head.map(([h, cls]) => `<th scope="col" class="${cls || ""}">${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}

function reportHtml(r, { heading = "Fund report" } = {}) {
  const p = r.performance, h = r.holdings, k = r.risk;
  const stat = (label, value, hint = "") => `<div class="stat"><div class="stat-label">${esc(label)}</div><div class="stat-value">${value}</div>${hint ? `<div class="muted small">${hint}</div>` : ""}</div>`;
  const holdRows = h.rows.map((x) => `<tr><td><a href="#/reports/position/${encodeURIComponent(x.symbol)}">${esc(x.symbol)}</a>${x.stale ? ` <span class="muted small">stored price</span>` : ""}</td><td class="num">${fmtNum(x.shares)}</td><td class="num">${usd(x.price)}</td><td class="num">${usd(x.value)}</td><td class="num">${pct(x.weight)}</td><td class="num">${spct(x.gainPct)}</td></tr>`);
  holdRows.push(`<tr class="rpt-cash"><td>Cash</td><td></td><td></td><td class="num">${usd(h.cash.value)}</td><td class="num">${pct(h.cash.weight)}</td><td></td></tr>`);
  holdRows.push(`<tr class="rpt-total"><td>Net asset value</td><td></td><td></td><td class="num">${usd(h.nav)}</td><td class="num">${pct(1)}</td><td></td></tr>`);
  const tx = r.transactions.rows.map((t) => `<tr><td>${day(t.date)}</td><td>${esc(t.type)}</td><td>${txt(t.symbol)}</td><td class="num">${t.shares ? fmtNum(t.shares) : DASH}</td><td class="num">${t.price ? usd(t.price) : DASH}</td><td class="num">${t.amount ? usd(t.amount) : DASH}</td><td class="num">${t.realizedGain === null || t.realizedGain === undefined ? DASH : usd(t.realizedGain)}</td></tr>`);
  const pitches = r.pitches.rows.map((x) => `<tr><td>${day(x.decidedAt || x.createdAt)}</td><td><a href="#/pitches/${x.id}">${esc(x.symbol)}</a></td><td>${esc(x.direction)}</td><td>${txt(x.title)}</td><td>${esc(x.status)}</td><td>${txt(x.author)}</td></tr>`);
  return `<section class="rpt-doc">
    <header class="rpt-head"><h2>Pitzer Investment Fund: ${esc(heading)}</h2>
      <p>Period ${esc(r.period.from)} to ${esc(r.period.to)} · generated ${esc(fmtAsOf(r.generatedAt))}</p></header>
    <h3>Performance against the benchmark</h3>
    <div class="rpt-stats">
      ${stat("Fund return", spct(p.totalReturn), "time-weighted, from the NAV ledger")}
      ${stat(`Benchmark (${esc(p.benchmarkLabel || p.benchmark || "")})`, spct(p.benchReturn), "total return")}
      ${stat("Excess return", spct(p.excess))}
      ${stat("Snapshots", fmtNum(p.snapshots), p.start ? `${esc(p.start)} to ${esc(p.end)}` : "")}
    </div>
    ${p.missing.map((m) => `<p class="muted rpt-missing">${esc(m)}</p>`).join("")}
    <h3>Risk</h3>
    <div class="rpt-stats">
      ${stat("Sharpe", k.sharpe === null ? DASH : k.sharpe.toFixed(2), k.rf !== null ? `vs 3-month T-bill (${esc(k.rfSource || "FRED")}) ${(k.rf).toFixed(2)}%` : "needs 20+ returns")}
      ${stat("Volatility (annual)", pct(k.volatility))}
      ${stat("Max drawdown", pct(k.maxDrawdown))}
      ${stat("Largest position", k.largestPosition ? `${esc(k.largestPosition.symbol)} ${pct(k.largestPosition.weight)}` : DASH, k.maxPositionPct ? `policy cap ${esc(k.maxPositionPct)}%` : "")}
      ${stat("Cash", pct(k.cashWeight))}
    </div>
    <h3>Holdings</h3>
    <p class="muted small">${esc(h.note)} Weights are shares of NAV including cash. ${h.coverage ? `${h.coverage.live} of ${h.coverage.total} priced live.` : ""}</p>
    ${table([["Holding"], ["Shares", "num"], ["Price", "num"], ["Value", "num"], ["Weight", "num"], ["Gain", "num"]], holdRows, "No holdings.")}
    <h3>Transactions in the period</h3>
    ${table([["Date"], ["Type"], ["Symbol"], ["Shares", "num"], ["Price", "num"], ["Amount", "num"], ["Realized", "num"]], tx, "No transactions in this period.")}
    ${tx.length ? `<p class="muted small">Dividends received ${usd(r.transactions.dividends)} · realized gains on sells ${usd(r.transactions.realizedGains)}</p>` : ""}
    <h3>Pitches in the period</h3>
    ${table([["Date"], ["Ticker"], ["Direction"], ["Title"], ["Status"], ["Author"]], pitches, "No pitches were created or decided in this period.")}
  </section>`;
}

function onePagerHtml(o) {
  const pos = o.position, pi = o.pitch, v = o.valuation;
  const kv = (k, val) => `<div class="rpt-kv"><dt>${esc(k)}</dt><dd>${val}</dd></div>`;
  const thesisText = pi?.thesis || o.thesis.text || "";
  const para = (t) => (t ? `<p class="rpt-text">${esc(String(t).slice(0, 1200))}</p>` : "");
  const news = [
    ...o.news.headlines.map((n) => `<li>${n.url ? `<a href="${esc(/^https?:/.test(n.url) ? n.url : "#")}" target="_blank" rel="noopener noreferrer">${esc(n.title || n.headline || "Headline")}</a>` : esc(n.title || n.headline || "Headline")} <span class="muted small">${day(n.date || n.time)}</span></li>`),
    ...o.news.briefs.map((b) => `<li><a href="${esc(b.link)}">${esc(b.headline)}</a> <span class="muted small">agent brief, ${day(b.createdAt)}</span></li>`),
    ...o.news.events.map((e) => `<li>${esc(e.title || e.kind)} <span class="muted small">${day(e.filedDate)}${e.source ? `, ${esc(e.source)}` : ""}</span></li>`),
  ];
  return `<article class="rpt-doc rpt-onepager">
    <header class="rpt-head"><h2>${esc(o.symbol)}${o.name ? ` <span class="company-name">${esc(o.name)}</span>` : ""}</h2>
      <p>${[o.sector, o.industry].filter(Boolean).map(esc).join(" · ") || "Sector not available"} · generated ${esc(fmtAsOf(o.generatedAt))}</p></header>
    ${o.missing.map((m) => `<p class="muted rpt-missing">${esc(m)}</p>`).join("")}
    <div class="rpt-cols">
      <section><h3>Position and P&amp;L</h3>
        ${pos ? `<dl class="rpt-dl">${kv("Shares", fmtNum(pos.shares))}${kv("Price", `${usd(pos.price)}${pos.stale ? ` <span class="muted small">stored${pos.asOf ? `, ${esc(fmtAsOf(pos.asOf))}` : ""}</span>` : ""}`)}${kv("Value", usd(pos.value))}${kv("Weight of NAV", pct(pos.weight))}${kv("Average cost", usd(pos.avgCost))}${kv("Unrealized P&amp;L", `${usd(pos.gain)} (${spct(pos.gainPct)})`)}${kv("Realized (sells)", usd(pos.realizedGain))}</dl>` : `<p class="muted">Not currently held.</p>`}
      </section>
      <section><h3>Valuation and key stats</h3>
        ${pi && pi.basePrice ? `<dl class="rpt-dl">${kv("Pitch bear / base / bull", `${usd(pi.bearPrice)} / ${usd(pi.basePrice)} / ${usd(pi.bullPrice)}`)}${kv("Upside to base case", spct(v.baseUpside))}</dl>` : ""}
        ${v.stats.length ? `<dl class="rpt-dl">${v.stats.map((s) => kv(s.label, statValue(s))).join("")}</dl>${sourceLine(v.source, v.asOf)}` : `<p class="muted">Key stats are not available.</p>`}
      </section>
    </div>
    <h3>Thesis and pitch</h3>
    ${pi ? `<p class="muted small">Pitch #${pi.id}: ${txt(pi.title)} (${esc(pi.status)}, ${esc(pi.direction)}) by ${txt(pi.author)}, ${day(pi.decidedAt || pi.createdAt)}${o.thesis.status ? ` · thesis status ${esc(o.thesis.status)}` : ""}</p>` : ""}
    ${thesisText ? para(thesisText) : `<p class="muted">No thesis text on file.</p>`}
    ${pi?.catalysts ? `<p class="rpt-text"><strong>Catalysts.</strong> ${esc(pi.catalysts.slice(0, 500))}</p>` : ""}
    ${pi?.risks ? `<p class="rpt-text"><strong>Risks.</strong> ${esc(pi.risks.slice(0, 500))}</p>` : ""}
    <div class="rpt-cols">
      <section><h3>Recent trades</h3>${o.trades.length ? `<ul class="rpt-list">${o.trades.map((t) => `<li>${day(t.date)} ${esc(t.type)} ${t.shares ? fmtNum(t.shares) : ""} ${t.price ? `@ ${usd(t.price)}` : ""}</li>`).join("")}</ul>` : `<p class="muted">No transactions on file.</p>`}</section>
      <section><h3>Recent news and notes</h3>${news.length ? `<ul class="rpt-list">${news.join("")}</ul>` : `<p class="muted">No recent news or briefs on file.</p>`}
        ${o.notes.length ? `<ul class="rpt-list">${o.notes.map((n) => `<li>${esc(String(n.body).slice(0, 240))} <span class="muted small">club note, ${day(n.updatedAt)}</span></li>`).join("")}</ul>` : ""}</section>
    </div>
  </article>`;
}

export async function mount(c, params = {}) {
  const kind = params.symbol ? "position" : params.kind === "pack" ? "pack" : "fund";
  const period = periodFromHash();
  const render = async () => {
    const body = c.querySelector("#rptBody");
    body.innerHTML = skeleton("rows", { rows: 6, label: kind === "pack" ? "Building the review pack" : "Building the report" });
    try {
      if (kind === "position") {
        const o = await api(`/api/reports/position/${encodeURIComponent(params.symbol)}`, { timeoutMs: 30000 });
        body.innerHTML = onePagerHtml(o);
      } else if (kind === "pack") {
        const r = await api(`/api/reports/pack?${q(period)}`, { timeoutMs: 45000 });
        body.innerHTML = `<div class="rpt-page">${reportHtml(r.report, { heading: "Review pack" })}</div>` +
          (r.onePagers.length ? r.onePagers.map((o) => `<div class="rpt-page">${onePagerHtml(o)}</div>`).join("") : emptyState({ title: "No holdings", body: "There are no positions to make one-pagers for." }));
      } else {
        body.innerHTML = reportHtml(await api(`/api/reports/fund?${q(period)}`, { timeoutMs: 30000 }));
      }
    } catch (e) {
      body.innerHTML = errorState({ title: "Couldn't build this report", detail: e.code === "timeout" ? "This took longer than expected. The data sources may be slow right now." : e.message, retryId: "rptRetry" });
      bindRetry(body, "rptRetry", render);
    }
  };
  const head = kind === "position"
    ? pageHead(`${esc(String(params.symbol).toUpperCase())} one-pager`, "A printable sheet for one holding.", `<button type="button" class="btn btn-ghost btn-sm" id="rptPrint">Print / save as PDF</button> <a class="btn btn-ghost btn-sm" href="#/research/${encodeURIComponent(params.symbol)}">Research page</a>`)
    : pageHead(kind === "pack" ? "Semester / annual review pack" : "Reports", kind === "pack" ? "The fund report for the period plus a one-pager for every holding. Print to PDF from your browser." : "Choose a period, then print to PDF or download the tables as CSV.");
  c.innerHTML = `${head}<div class="rpt-wrap">${kind === "position" ? "" : picker(period, kind)}<div id="rptBody"></div></div>`;
  c.querySelector("#rptPrint")?.addEventListener("click", () => window.print());
  const form = c.querySelector("#rptForm");
  const apply = (from, to) => {
    const base = kind === "pack" ? "#/reports/pack" : "#/reports";
    location.hash = `${base}?from=${from}&to=${to}`;
  };
  form?.addEventListener("submit", (e) => { e.preventDefault(); apply(form.from.value, form.to.value); });
  form?.querySelectorAll("[data-preset]").forEach((b) => b.addEventListener("click", () => apply(PRESETS.find(([l]) => l === b.dataset.preset)[1](), today())));
  await render();
}
