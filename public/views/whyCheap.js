// "Why is it cheap?" for one stock: the evidence that separates a real discount from a value trap, check by check.
// Route #/why-cheap/:symbol. Server: routes/whyCheap.js, workflow lib/agents/workflows/whyCheap.js.
import { esc, api, pageHead, skeleton, errorState, can, toast } from "../shared.js";

export const title = (p) => `Why is ${String(p.symbol || "").toUpperCase()} cheap?`;

const VERDICT = {
  likely_real_discount: ["Leans real discount", "badge-owned"],
  likely_value_trap: ["Leans value trap", "badge-danger"],
  unclear: ["Unclear", "badge-warn"],
};
const LEAN = { discount: ["Real discount", "lean-discount"], trap: ["Value trap", "lean-trap"], neutral: ["Neutral", "lean-neutral"], no_data: ["No data", "lean-none"] };
const n = (v, suffix = "") => (v == null ? "—" : `${Number(v).toFixed(1)}${suffix}`);

function valuationStrip(v) {
  if (!v?.stock) return "";
  const rows = [["P/E", "pe"], ["Forward P/E", "forwardPe"], ["P/S", "ps"], ["P/B", "pb"], ["Dividend yield", "dividendYield", "%"]].filter(([, k]) => v.stock[k] != null);
  if (!rows.length) return "";
  return `<div class="table-wrap"><table class="data-table wc-val"><caption class="sr-only">Valuation against medians</caption>
    <thead><tr><th scope="col" class="left">Measure</th><th scope="col" class="num">${esc(v.stock.name || "This stock")}</th><th scope="col" class="num">Industry median (${v.industryMedians.stocks})</th><th scope="col" class="num">Sector median (${v.sectorMedians.stocks})</th></tr></thead>
    <tbody>${rows.map(([label, k, s = ""]) => `<tr><th scope="row" class="left">${label}</th><td class="num">${n(v.stock[k], s)}</td><td class="num">${n(v.industryMedians[k], s)}</td><td class="num">${n(v.sectorMedians[k], s)}</td></tr>`).join("")}</tbody></table></div>
    <p class="muted small">${v.stock.pePctile != null ? `P/E ranks ${v.stock.pePctile} of 100 in its sector (0 = cheapest). ` : ""}Medians from the nightly Finviz pull${v.as_of ? `, ${esc(String(v.as_of).slice(0, 10))}` : ""}.</p>`;
}

function report(sym, r) {
  const o = r.output;
  const [vLabel, vClass] = VERDICT[o.verdict] || VERDICT.unclear;
  return `<section class="wc-head">
      <p><span class="badge ${vClass}">${vLabel}</span></p>
      <p class="wc-headline">${esc(o.headline || "")}</p>
      <p>${esc(o.summary || "")}</p>
    </section>
    ${o.unbacked?.length ? `<p class="notice" role="note">Some numbers in this write-up don't appear in the data it was given: ${esc(o.unbacked.join(", "))}. Check them before relying on them.</p>` : ""}
    ${valuationStrip(o.valuation)}
    <h3 class="section-title">The checks</h3>
    <ol class="wc-checks">${o.checks.map((c) => {
      const [l, cls] = LEAN[c.leans] || LEAN.no_data;
      return `<li class="wc-check"><div class="wc-check-head"><strong>${esc(c.label)}</strong><span class="wc-lean ${cls}">${l}</span></div>
        <p class="muted small">${esc(c.question)}</p><p>${esc(c.finding)}</p>${c.link ? `<a class="small" href="${esc(c.link)}">See the data</a>` : ""}</li>`;
    }).join("")}</ol>
    ${o.questions?.length ? `<h3 class="section-title">Answer these before pitching</h3><ul>${o.questions.map((q) => `<li>${esc(q)}</li>`).join("")}</ul>` : ""}
    <p class="muted small">AI-written research aid from the app's own data, not advice. ${r.createdAt ? `Run ${esc(String(r.createdAt).slice(0, 16).replace("T", " "))} UTC. ` : ""}<a href="#/agents/runs/${r.runId}">How it was made</a></p>`;
}

export async function mount(container, params) {
  const sym = String(params.symbol || "").toUpperCase();
  const actions = `<a class="btn btn-ghost" href="#/research/${encodeURIComponent(sym)}">Research ${esc(sym)}</a>${can("member") ? `<a class="btn btn-ghost" href="#/pitches/new/${encodeURIComponent(sym)}?from=whycheap">Start a pitch from this</a>` : ""}${can("ai") ? `<button class="btn btn-primary" type="button" id="wc-run">Investigate</button>` : ""}`;
  container.innerHTML = pageHead(`Why is ${esc(sym)} cheap?`, "A cheap stock is either a bargain or cheap for a reason. This checks valuation against peers, estimate revisions, the balance sheet, filing red flags, insiders, short interest, price and news.", actions)
    + `<div class="page-pad" id="wc-body">${skeleton("rows", { rows: 5 })}</div>`;
  const body = container.querySelector("#wc-body"), btn = container.querySelector("#wc-run");
  const show = (r) => {
    body.innerHTML = r?.output ? report(sym, r) : `<div class="empty-state"><p class="muted">No investigation of ${esc(sym)} yet.${can("ai") ? " Press Investigate to run one. It takes about half a minute." : " A member with AI access can run one."}</p></div>`;
    const today = r?.createdAt && String(r.createdAt).slice(0, 10) === new Date().toISOString().slice(0, 10);
    if (btn) { btn.textContent = r?.output ? "Update" : "Investigate"; btn.hidden = !!(r?.output && today); }   // one run per stock per day
  };
  let current = null;
  try { current = await api(`/api/research/${encodeURIComponent(sym)}/why-cheap`); show(current); }
  catch (err) { body.innerHTML = errorState({ title: "Couldn't load the investigation.", detail: err.message }); }
  btn?.addEventListener("click", async () => {
    btn.disabled = true;
    const prev = body.innerHTML;
    body.innerHTML = `<p class="muted" role="status">Gathering valuation, estimates, financials, filings, insider trades, price and news for ${esc(sym)}, then weighing them. About half a minute.</p>${skeleton("rows", { rows: 5 })}`;
    try {
      const r = await api(`/api/research/${encodeURIComponent(sym)}/why-cheap`, { method: "POST", body: JSON.stringify({}) });
      current = r; show(r);
    } catch (err) { body.innerHTML = prev; toast(err.message, { type: "error" }); }
    btn.disabled = false;
  });
}
