// Stock screener over the whole market, run on the nightly Finviz pull (server: routes/dataScreen.js, engine
// lib/data/screen.js, fields lib/data/fields.js). Route #/screen. Filters are chips that open an editor; the URL
// holds the screen (f=field:op:value, sort, cols) so a link or a saved view reopens it. Rows link to research.
import { esc, api, pageHead, skeleton, errorState, toast, can, subTabs, signed, sortHeader, bindSort, fmtMoneyCompact } from "../shared.js";
import { IDEAS_TABS } from "./screener.js";
import { tableToolsHtml, bindTableTools, visibleColumns, copyLinkHtml, bindCopyLink } from "../ui/table.js";

export const title = "Screen";

// ---- Formatting by the field's unit ----
const money = (n) => fmtMoneyCompact(n);
const compact = (n) => (n == null ? "—" : Math.abs(n) >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : Math.abs(n) >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : Math.abs(n) >= 1e3 ? `${(n / 1e3).toFixed(0)}K` : String(Math.round(n * 100) / 100));
function fmt(f, v) {
  if (v == null || v === "") return "—";
  if (f.unit === "rank") return String(Math.round(v));
  if (f.type !== "number") return esc(String(v));
  if (f.unit === "usd") return money(v);
  if (f.unit === "price") return `$${v.toFixed(2)}`;
  if (f.unit === "pct") return `${v.toFixed(Math.abs(v) >= 100 ? 0 : 1)}%`;
  if (f.unit === "score") return v.toFixed(2);
  if (f.unit === "x") return v.toFixed(1);
  return compact(v);
}
const SIGNED = new Set(["changePct", "perfWeek", "perfMonth", "perfQuarter", "perfHalf", "perfYtd", "perfYear", "upside", "epsGrowthThisYear", "epsGrowthNextYear", "epsGrowthNext5y", "epsGrowth5y", "salesGrowth5y", "epsGrowthQoq", "salesGrowthQoq", "insiderTrans", "instTrans"]);
const BLANK = `<span class="muted" title="No value. Finviz leaves a measure blank when it doesn't apply (no earnings means no P/E, no dividend means no payout ratio) or isn't reported.">—</span>`;
const cellHtml = (f, v) => (v == null || v === "" ? BLANK : SIGNED.has(f.key) ? signed(v, fmt(f, v)) : fmt(f, v));

// "2B" -> 2e9, "300m" -> 3e8, "12.5" -> 12.5, "" -> null
function amount(s) {
  const m = /^\s*(-?\d*\.?\d+)\s*([kmbt]?)\s*%?\s*$/i.exec(String(s ?? "").replace(/[$,]/g, ""));
  return m ? Number(m[1]) * ({ k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[m[2].toLowerCase()] || 1) : null;
}
const inputVal = (f, v) => (v == null ? "" : f.unit === "usd" ? money(v).replace("$", "").replace(/\.0(?=\D*$)/, "") : String(v));

// ---- Column sets ----
const COLSETS = [
  ["overview", "Overview", ["name", "sector", "marketCap", "pe", "price", "changePct", "dividendYield"]],
  ["scores", "Scores", ["name", "sector", "marketCap", "valueScore", "qualityScore", "growthScore", "momentumScore"]],
  ["valuation", "Valuation", ["marketCap", "pe", "pePctile", "forwardPe", "peg", "ps", "pb", "fcfYield"]],
  ["growth", "Growth", ["epsGrowthThisYear", "epsGrowthNextYear", "epsGrowthNext5y", "salesGrowth5y", "salesGrowthQoq"]],
  ["quality", "Quality", ["roe", "grossMargin", "operatingMargin", "profitMargin", "debtToEquity", "currentRatio"]],
  ["ownership", "Ownership", ["insiderOwn", "insiderTrans", "instOwn", "shortFloat", "shortRatio"]],
  ["performance", "Performance", ["perfWeek", "perfMonth", "perfYtd", "perfYear", "high52w", "rsi", "sma200"]],
  ["analysts", "Analysts", ["price", "targetPrice", "upside", "analystRecom", "earningsDate", "daysToEarnings"]],
];

// ---- Starting screens, by what a member is trying to find (built on the house definitions in lib/data/fields.js) ----
// [goal, name, what it finds (plain words), filters, sort]. A card whose fields the stored pull doesn't have yet is hidden.
const TEMPLATES = [
  ["Bargains", "Cheap for its sector", "Profitable companies priced low against similar companies on several measures at once.", ["valueScore:min:80", "profitMargin:min:0", "marketCap:min:2000000000"], "-valueScore"],
  ["Bargains", "Cash machines", "Businesses that turn a lot of their price into free cash each year, without heavy debt.", ["fcfYield:min:6", "debtToEquity:max:1", "marketCap:min:1000000000"], "-fcfYield"],
  ["Bargains", "Growth at a fair price", "Earnings expected to grow, at a P/E that is low for that growth (PEG under 1.5).", ["peg:between:0.01,1.5", "epsGrowthNextYear:min:10", "marketCap:min:2000000000"], "peg"],
  ["Quality", "Quality compounders", "High returns on capital, healthy margins, low debt, and still growing.", ["qualityScore:min:80", "epsGrowthNextYear:min:5", "marketCap:min:2000000000"], "-qualityScore"],
  ["Quality", "Quality at a fair price", "Strong businesses that are not expensive for their sector.", ["qualityScore:min:70", "valueScore:min:60", "marketCap:min:2000000000"], "-qualityScore"],
  ["Income", "Dependable dividends", "Yields of 3% or more, paid out of earnings with room to spare, from solid businesses.", ["dividendYield:min:3", "payoutRatio:max:75", "qualityScore:min:50", "marketCap:min:2000000000"], "-dividendYield"],
  ["Income", "Calm large caps", "Big companies whose share price moves less than the market.", ["marketCap:min:10000000000", "beta:max:0.8", "volatilityMonth:max:2"], "volatilityMonth"],
  ["Growth", "Fast growers", "The fastest-growing companies in their sector on expected and recent growth.", ["growthScore:min:85", "salesGrowthQoq:min:15", "marketCap:min:300000000"], "-growthScore"],
  ["Growth", "Small-cap growth", "Smaller companies ($300M to $2B) with fast expected earnings and sales growth.", ["marketCap:between:300000000,2000000000", "epsGrowthNextYear:min:15", "salesGrowthQoq:min:10"], "-epsGrowthNextYear"],
  ["Momentum", "Strong trends", "Stocks rising faster than their sector over 3 to 12 months and above their 200-day average.", ["momentumScore:min:85", "sma200:min:0", "avgVolume:min:500000"], "-momentumScore"],
  ["Momentum", "Near 52-week highs", "Up 20% or more in a year and within 5% of the high.", ["high52w:min:-5", "perfYear:min:20", "avgVolume:min:500000"], "-perfYear"],
  ["Contrarian", "Beaten down, still profitable", "At least 30% off the high but still making money. Check why before buying.", ["high52w:max:-30", "profitMargin:min:5", "marketCap:min:1000000000"], "high52w"],
  ["Contrarian", "Insiders buying", "Executives and directors added to their own shares over the last 6 months.", ["insiderTrans:min:5", "marketCap:min:300000000"], "-insiderTrans"],
  ["Contrarian", "Short squeeze watch", "Heavily shorted and slow to cover. High risk both ways.", ["shortFloat:min:15", "shortRatio:min:5", "avgVolume:min:500000"], "-shortFloat"],
  ["Events", "Reporting this week", "Companies over $2B that report earnings in the next 7 days.", ["daysToEarnings:between:0,7", "marketCap:min:2000000000"], "daysToEarnings"],
  ["Events", "S&P 500 bargains", "Members of the S&P 500 that are cheap for their sector.", ["index:in:S&P 500", "valueScore:min:70"], "-valueScore"],
];
const templateFields = (f) => f.map((x) => x.split(":")[0]);

function startGallery(meta) {
  const usable = TEMPLATES.map((t, i) => [t, i]).filter(([t]) => templateFields(t[3]).every((k) => meta.byKey[k]?.available));
  if (!usable.length) return "";
  // One pick per goal first, so the first row covers every kind of idea; the rest fold away.
  const goals = [...new Set(usable.map(([t]) => t[0]))];
  const first = goals.map((g) => usable.find(([t]) => t[0] === g));
  const rest = usable.filter((u) => !first.includes(u));
  const card = ([t, i]) => `<button type="button" class="screen-card" data-tpl="${i}"><span class="screen-card-goal">${esc(t[0])}</span><strong>${esc(t[1])}</strong><span>${esc(t[2])}</span></button>`;
  return `<section class="screen-start" aria-labelledby="screen-start-h">
    <h2 id="screen-start-h" class="screen-start-h">Not sure what to look for? Start from a goal</h2>
    <p class="muted small">Each one is a set of ordinary filters. Pick one, then change any chip to make it yours.</p>
    <div class="screen-start-grid">${first.map(card).join("")}</div>
    ${rest.length ? `<details class="screen-start-more"><summary class="small">${rest.length} more starting screens</summary><div class="screen-start-grid">${rest.map(card).join("")}</div></details>` : ""}
  </section>`;
}

const DEFAULT_PRESET = 0; // Cheap for its sector: value score 80+, profitable, $2B and up

// ---- URL <-> state ----
const toParam = (f) => `${f.field}:${f.op}:${f.op === "in" || f.op === "notIn" ? f.value.join("|") : f.op === "between" ? f.value.map((x) => (x == null ? "" : x)).join(",") : f.value}`;
function queryOf(st, { forUrl = false } = {}) {
  const q = new URLSearchParams();
  for (const f of st.filters) q.append("f", toParam(f));
  if (forUrl && !st.filters.length && !st.legacy) q.set("all", "1");   // an empty screen is "all stocks" on purpose, not the starting preset
  if (st.sort && st.sort !== "-marketCap") q.set("sort", st.sort);
  if (forUrl && st.cols !== "overview") q.set("cols", st.cols);
  if (st.universe === "all") q.set("universe", "all");
  if (st.offset) q.set("offset", st.offset);
  if (!forUrl && st.legacy) for (const [k, v] of Object.entries(st.legacy)) q.set(k, v);
  if (!forUrl && st.limit !== 100) q.set("limit", st.limit);
  return q.toString();
}

// ---- Chips ----
const OP_WORD = { min: "≥", max: "≤" };
const short = (def, v) => fmt(def, v).replace(/\.0(?=\D*$)/, "");   // "17.0" -> "17", "15.0%" -> "15%" in chip labels
function chipText(f, def) {
  if (f.op === "in") return `${def.label}: ${f.value.join(", ")}`;
  if (f.op === "notIn") return `${def.label} not ${f.value.join(", ")}`;
  if (f.op === "between") {
    const [lo, hi] = f.value;
    return lo == null ? `${def.label} ≤ ${short(def, hi)}` : hi == null ? `${def.label} ≥ ${short(def, lo)}` : `${def.label} ${short(def, lo)} to ${short(def, hi)}`;
  }
  return `${def.label} ${OP_WORD[f.op]} ${short(def, f.value)}`;
}

function chips(st, meta, out) {
  const counts = out?.funnel || [];
  return st.filters.map((f, i) => {
    const def = meta.byKey[f.field];
    if (!def) return "";
    const n = counts[i]?.count;
    return `<span class="screen-chip${st.editing === i ? " is-editing" : ""}"><button type="button" class="filter-chip" data-edit="${i}" aria-expanded="${st.editing === i}">${esc(chipText(f, def))}${n != null ? `<span class="filter-chip-n" title="Stocks left after this filter">${n.toLocaleString()}</span>` : ""}</button><button type="button" class="screen-chip-x" data-remove="${i}" aria-label="Remove ${esc(def.label)} filter">×</button></span>`;
  }).join("") + `<button type="button" class="filter-chip screen-add" data-edit="new" aria-expanded="${st.editing === "new"}">+ Add filter</button>${st.filters.length ? `<button type="button" class="btn-link small" data-clear>Clear all</button>` : ""}`;
}

// ---- Filter editor ----
function editor(st, meta) {
  const i = st.editing;
  if (i == null) return "";
  const cur = i === "new" ? null : st.filters[i];
  const key = st.draftField || cur?.field || "";
  const def = meta.byKey[key];
  const groups = meta.groups.map((g) => {
    const opts = meta.fields.filter((f) => f.group === g && f.available && f.type !== "text");
    return opts.length ? `<optgroup label="${esc(g)}">${opts.map((f) => `<option value="${f.key}" data-search="${esc(`${f.label} ${f.group} ${f.help || ""}`.toLowerCase())}" ${f.key === key ? "selected" : ""}>${esc(f.label)}${f.coverage != null && f.coverage < 0.3 ? " (few stocks have it)" : ""}</option>`).join("")}</optgroup>` : "";
  }).join("");
  let body = "";
  if (def?.type === "number") {
    const op = cur?.field === key ? cur.op : "min";
    const [lo, hi] = op === "between" ? cur.value : op === "min" ? [cur?.field === key ? cur.value : null, null] : [null, cur?.field === key ? cur.value : null];
    const unit = def.unit === "pct" ? "%" : def.unit === "usd" ? "e.g. 2B or 300M" : def.unit === "price" ? "$" : "";
    body = `<div class="screen-range">
      <label>At least <input name="lo" inputmode="decimal" autocomplete="off" value="${esc(inputVal(def, lo))}" placeholder="${esc(unit || "any")}"></label>
      <label>At most <input name="hi" inputmode="decimal" autocomplete="off" value="${esc(inputVal(def, hi))}" placeholder="${esc(unit || "any")}"></label>
    </div>${key === "marketCap" ? `<div class="screen-sizes" role="group" aria-label="Size presets">${Object.entries(meta.sizes).map(([k, [a, b]]) => `<button type="button" class="btn btn-sm btn-ghost" data-size="${k}" data-lo="${a ?? ""}" data-hi="${b ?? ""}">${k[0].toUpperCase() + k.slice(1)}</button>`).join("")}</div>` : ""}`;
  } else if (def?.type === "enum") {
    const chosen = new Set(cur?.field === key ? cur.value : []);
    const not = cur?.field === key && cur.op === "notIn";
    const vals = meta.values[key] || [];
    body = `<label>Match <select name="op"><option value="in">is one of</option><option value="notIn" ${not ? "selected" : ""}>is not</option></select></label>
      ${vals.length > 12 ? `<input type="search" class="screen-enum-search" placeholder="Search ${esc(def.label.toLowerCase())}" aria-label="Search ${esc(def.label.toLowerCase())}">` : ""}
      <div class="screen-enum">${vals.map((v) => `<label><input type="checkbox" name="v" value="${esc(v.value)}" ${chosen.has(v.value) ? "checked" : ""}> ${esc(v.value)} <span class="muted">${v.count.toLocaleString()}</span></label>`).join("")}</div>`;
  }
  return `<form class="screen-editor" id="screen-editor">
    ${def ? "" : `<input type="search" class="screen-field-search" placeholder="Search measures, like yield, debt or growth" aria-label="Search measures">`}
    <label>Measure <select name="field" required><option value="">Choose a measure</option>${groups}</select></label>
    ${def?.help ? `<p class="muted small">${esc(def.help)}</p>` : ""}
    ${def ? typicalHtml(def) : ""}
    ${body}
    <div class="screen-editor-actions">
      ${def ? `<button class="btn btn-sm" type="submit">${cur ? "Update filter" : "Add filter"}</button>` : ""}
      <button class="btn btn-sm btn-ghost" type="button" data-cancel>Cancel</button>
    </div>
  </form>`;
}

// What a normal value looks like across stocks, and one-click ranges from it, so nobody has to guess a number.
function typicalHtml(def) {
  const cov = def.coverage != null && def.coverage < 0.95 ? ` ${Math.round(def.coverage * 100)}% of stocks have a value; the rest are left out by this filter.` : "";
  const t = def.typical;
  if (def.type !== "number" || !t) return cov ? `<p class="muted small">${esc(cov.trim())}</p>` : "";
  const v = (x) => short(def, x);
  const round = (x) => (x == null || def.unit === "usd" ? x : Number(Number(x).toPrecision(3)));   // 20.8675 -> 20.9 in the box
  const picks = [
    ["Lowest 25%", null, round(t.p25)], ["Below the middle", null, round(t.p50)], ["Above the middle", round(t.p50), null], ["Highest 25%", round(t.p75), null],
  ];
  return `<p class="muted small screen-typical">Typical stock: <strong>${v(t.p50)}</strong>. Middle half: ${v(t.p25)} to ${v(t.p75)}.${esc(cov)}</p>
    <div class="screen-picks" role="group" aria-label="Quick ranges">${picks.map(([label, lo, hi]) => `<button type="button" class="btn btn-sm btn-ghost" data-pick-lo="${lo ?? ""}" data-pick-hi="${hi ?? ""}">${label} (${lo == null ? `≤ ${v(hi)}` : `≥ ${v(lo)}`})</button>`).join("")}</div>`;
}

function readEditor(form, def) {
  const fd = new FormData(form);
  if (def.type === "enum") {
    const vals = fd.getAll("v");
    return vals.length ? { field: def.key, op: fd.get("op") || "in", value: vals } : { error: `Tick at least one ${def.label.toLowerCase()}.` };
  }
  const lo = amount(fd.get("lo")), hi = amount(fd.get("hi"));
  if ((fd.get("lo") && lo == null) || (fd.get("hi") && hi == null)) return { error: "Type a number, like 15, 2.5 or 2B." };
  if (lo == null && hi == null) return { error: "Type at least one number." };
  if (lo != null && hi != null) return { field: def.key, op: "between", value: [Math.min(lo, hi), Math.max(lo, hi)] };
  return lo != null ? { field: def.key, op: "min", value: lo } : { field: def.key, op: "max", value: hi };
}

// ---- Shown when no market data is stored yet (screener and market overview) ----
export function noDataYet(configured) {
  const when = configured
    ? "No market data has been pulled yet. The daily pull runs on weekdays after the US market closes (about 5 PM Eastern) and fills this in."
    : "No market data yet. It needs the Finviz key (FINVIZ_API_TOKEN) on the server; once that is set, the daily pull runs on weekdays after the US market closes (about 5 PM Eastern).";
  const admin = can("admin")
    ? `<p><button class="btn btn-sm" type="button" data-pull-now>Pull market data now</button> <a class="small" href="#/data-health">Data health</a></p><p class="muted small" data-pull-status role="status"></p>`
    : `<p class="muted small">An admin can also run the pull now from this page.</p>`;
  return `<div class="empty-state"><p class="muted">${when}</p>${admin}</div>`;
}

// Wires the "Pull market data now" button inside `root`; reloads the page when the pull finishes.
export function bindPullNow(root, onDone) {
  const btn = root.querySelector("[data-pull-now]");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    const status = root.querySelector("[data-pull-status]");
    btn.disabled = true;
    if (status) status.textContent = "Pulling every listed stock from Finviz. This can take a minute.";
    try {
      const out = await api("/api/admin/universe/pull", { method: "POST" });
      toast(`Pulled ${out.rows} stocks.`, { type: "success" });
      onDone();
    } catch (err) {
      btn.disabled = false;
      if (status) status.textContent = `The pull failed: ${err.message}`;
    }
  });
}

// ---- Results ----
function columnsFor(st, meta) {
  const set = (COLSETS.find((c) => c[0] === st.cols) || COLSETS[0])[2];
  const extra = [...st.filters.map((f) => f.field), st.sort.replace(/^-/, "")].filter((k) => !set.includes(k) && meta.byKey[k]?.type === "number");
  return [...new Set([...set, ...extra])].map((k) => meta.byKey[k]).filter((f) => f && f.available);
}

function results(st, meta, out) {
  if (!out.total) return noDataYet(out.configured);
  if (!out.matched) {
    const killer = out.funnel.findIndex((s) => s.count === 0);
    const def = meta.byKey[st.filters[killer]?.field];
    return `<div class="empty-state"><p class="muted">No stocks match all of these filters.${def ? ` The list empties at <strong>${esc(chipText(st.filters[killer], def))}</strong>.` : ""}</p>${def ? `<button class="btn btn-sm btn-ghost" type="button" data-remove="${killer}">Remove that filter</button>` : ""}</div>`;
  }
  const cols = visibleColumns("screen", columnsFor(st, meta));
  const sortState = { key: st.sort.replace(/^-/, ""), dir: st.sort.startsWith("-") ? -1 : 1 };
  const ai = can("ai");
  const head = `<tr>${sortHeader("symbol", "Ticker", sortState, { align: "left" })}${cols.map((f) => sortHeader(f.key, esc(f.label), sortState, { align: f.type === "number" ? "num" : "left" })).join("")}${ai ? `<th scope="col" class="left"><span class="sr-only">Investigate</span></th>` : ""}</tr>`;
  const body = out.rows.map((r) => `<tr>
    <th scope="row" class="left"><a href="#/research/${encodeURIComponent(r.symbol)}">${esc(r.symbol)}</a>${r.held ? ` <span class="badge badge-owned">Held</span>` : r.watching ? ` <span class="badge badge-watch">Watching</span>` : ""}</th>
    ${cols.map((f) => `<td class="${f.type === "number" ? "num" : "left"}" data-label="${esc(f.label)}">${cellHtml(f, r[f.key])}</td>`).join("")}
    ${ai ? `<td class="left"><a class="small nowrap" href="#/why-cheap/${encodeURIComponent(r.symbol)}" title="Is ${esc(r.symbol)} a real discount or a value trap?">Why cheap?</a></td>` : ""}
  </tr>`).join("");
  const from = out.offset + 1, to = out.offset + out.rows.length;
  const pager = out.matched > st.limit ? `<nav class="screen-pager" aria-label="Pages of results"><button class="btn btn-sm btn-ghost" type="button" data-page="prev" ${out.offset <= 0 ? "disabled" : ""}>Previous ${st.limit}</button><span role="status">Showing ${from.toLocaleString()}\u2013${to.toLocaleString()} of ${out.matched.toLocaleString()}</span><button class="btn btn-sm btn-ghost" type="button" data-page="next" ${to >= out.matched ? "disabled" : ""}>Next ${st.limit}</button></nav>` : "";
  const more = pager;
  return `<div class="table-head-tools"><span class="muted small">${out.rows.length ? `Showing ${from.toLocaleString()}\u2013${to.toLocaleString()} of ${out.matched.toLocaleString()}` : ""}</span>${tableToolsHtml()}</div><div class="table-wrap"><table class="data-table screen-table kit-table"><thead>${head}</thead><tbody>${body}</tbody></table></div>${more}`;
}

function summary(st, out) {
  if (!out.total) return "";
  const when = out.as_of ? new Date(out.as_of).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : null;
  const count = st.filters.length ? `<strong>${out.matched.toLocaleString()}</strong> of ${out.total.toLocaleString()} stocks match.` : `All ${out.total.toLocaleString()} stocks.`;
  const shown = out.hiddenFunds ? ` <span class="muted small">${out.hiddenFunds.toLocaleString()} ETFs and funds are left out.</span>` : out.universe === "all" ? ` <span class="muted small">Includes ETFs and funds.</span>` : "";
  return `<p class="screen-count" role="status">${count}${shown} <span class="muted small">${when ? `Prices and data as of ${esc(when)}${out.stale ? " (older than usual: the daily pull may have failed)" : ""}. ` : ""}For PIF members only.</span></p>
    ${out.errors?.length ? `<p class="muted small">Skipped: ${esc(out.errors.join(" "))}</p>` : ""}`;
}

// ---- Saved views ----
async function views(container, st, rerun) {
  const box = container.querySelector("#screen-views");
  let list = [];
  try { list = (await api("/api/data/screen-views")).views; } catch { box.innerHTML = ""; return; }
  // S1: saved screens are always-visible tabs ("All stocks" first), not a dropdown.
  let activeId = box.dataset.active || "";
  const draw = () => {
    box.innerHTML = `<div class="seg screen-tabs" role="tablist" aria-label="Saved screens">
      <button type="button" class="seg-btn" role="tab" aria-selected="${!activeId}" data-vid="">All stocks</button>
      ${list.map((v) => `<button type="button" class="seg-btn" role="tab" aria-selected="${String(v.id) === activeId}" data-vid="${v.id}" title="${v.author ? `Saved by ${esc(v.author)}` : ""}">${esc(v.name)}</button>`).join("")}
    </div>
    <button class="btn btn-sm btn-ghost" type="button" id="view-del" ${list.find((x) => String(x.id) === activeId)?.mine ? "" : "hidden"}>Delete</button>
    <input id="view-name" type="text" maxlength="60" placeholder="Name this screen" aria-label="Name for a new saved screen">
    <button class="btn btn-sm btn-ghost" type="button" id="view-save">Save screen</button>`;
  };
  draw();
  const pick = { get value() { return activeId; } };
  let del = box.querySelector("#view-del");
  box.onclick = (e) => {
    const t = e.target.closest("[data-vid]");
    if (!t) return;
    activeId = t.dataset.vid;
    box.dataset.active = activeId;
    const v = list.find((x) => String(x.id) === activeId);
    const f = v?.filters || {};
    Object.assign(st, { filters: [], legacy: null, sort: f.sort || "-marketCap", cols: f.cols || "overview", universe: f.universe === "all" ? "all" : "stocks", limit: 100, editing: null });
    const uni = container.querySelector("#screen-universe");
    if (uni) uni.checked = st.universe === "all";
    if (v) {
      if (f.f) st.filters = f.f.map(fromParam).filter(Boolean);
      else st.legacy = Object.fromEntries(Object.entries(f).filter(([k]) => !["sort", "cols", "universe"].includes(k)));
    }
    draw();
    del = box.querySelector("#view-del");
    bindBox();
    rerun();
  };
  function bindBox() {
    box.querySelector("#view-del")?.addEventListener("click", delHandler);
    box.querySelector("#view-save")?.addEventListener("click", saveHandler);
  }
  async function delHandler() {
    try { await api(`/api/data/screen-views/${encodeURIComponent(pick.value)}`, { method: "DELETE" }); toast("Screen deleted.", { type: "success" }); delete box.dataset.active; } catch (err) { toast(err.message, { type: "error" }); }
    views(container, st, rerun);
  }
  async function saveHandler() {
    const name = box.querySelector("#view-name").value.trim();
    if (!name) { toast("Type a name for the screen first.", { type: "error" }); return; }
    if (!st.filters.length) { toast("Add at least one filter before saving.", { type: "error" }); return; }
    try { await api("/api/data/screen-views", { method: "POST", body: JSON.stringify({ name, filters: { f: st.filters.map(toParam), sort: st.sort, cols: st.cols, ...(st.universe === "all" ? { universe: "all" } : {}) } }) }); toast("Screen saved.", { type: "success" }); } catch (err) { toast(err.message, { type: "error" }); }
    views(container, st, rerun);
  }
  bindBox();
}

function fromParam(s) {
  const str = String(s), a = str.indexOf(":"), b = str.indexOf(":", a + 1);
  if (a < 0 || b < 0) return null;
  const field = str.slice(0, a), op = str.slice(a + 1, b), raw = str.slice(b + 1);
  if (op === "in" || op === "notIn") return { field, op, value: raw.split("|") };
  if (op === "between") return { field, op, value: raw.split(",").map((v) => (v === "" ? null : Number(v))) };
  return { field, op, value: Number(raw) };
}

// ---- Plain-English box (members with AI access) ----
const EXAMPLES = ["Profitable small-cap banks yielding over 3%", "Cheap large-cap tech with expected EPS growth over 15%", "Beaten-down healthcare stocks with insider buying"];
function nlBox() {
  if (!can("ai")) return "";
  return `<form class="screen-nl" id="screen-nl" role="search">
    <label for="screen-nl-text" class="sr-only">Describe the stocks you want</label>
    <input id="screen-nl-text" name="text" type="text" maxlength="300" autocomplete="off" placeholder="Describe a screen, like &quot;${esc(EXAMPLES[0].toLowerCase())}&quot;">
    <button class="btn btn-sm" type="submit">Screen</button>
  </form>
  <div class="screen-nl-note" id="screen-nl-note" role="status"></div>`;
}
function nlNote(r) {
  if (!r) return `<span class="muted small">Try: ${EXAMPLES.map((e) => `<button type="button" class="btn-link small" data-example="${esc(e)}">${esc(e)}</button>`).join(" · ")}</span>`;
  if (!r.isScreen) return `<p class="small">That reads like a question rather than a screen. <a href="#/agents">Ask PIF</a> answers questions; here, describe the stocks you want to list.</p>`;
  return `${r.fallback ? `<p class="small muted">${esc(r.note)}</p>` : ""}${r.assumptions.length ? `<p class="small"><strong>Read as:</strong> ${esc(r.assumptions.join("; "))}. Edit any chip to change it.</p>` : ""}
    ${r.unmapped.length ? `<p class="small muted"><strong>Not used:</strong> ${esc(r.unmapped.join(" "))}</p>` : ""}
    ${!r.filters.length && r.isScreen ? `<p class="small">No filters could be made from that. Try naming a measure, like P/E, dividend yield or market cap.</p>` : ""}`;
}

// ---- Page ----
export async function mount(container) {
  const params = new URLSearchParams(location.hash.split("?")[1] || "");
  const legacyKeys = ["marketCap", "sector", "peMax", "dividendYieldMin", "avgVolumeMin", "priceMin"];
  const legacy = Object.fromEntries(legacyKeys.filter((k) => params.get(k)).map((k) => [k, params.get(k)]));
  const st = {
    filters: params.getAll("f").map(fromParam).filter(Boolean),
    all: params.get("all") === "1",
    legacy: Object.keys(legacy).length ? legacy : null,
    sort: params.get("sort") || "-marketCap",
    cols: COLSETS.some((c) => c[0] === params.get("cols")) ? params.get("cols") : "overview",
    limit: 100, offset: Math.max(0, Number(params.get("offset")) || 0), editing: null, draftField: null,
    universe: params.get("universe") === "all" ? "all" : "stocks",
  };
  // Opening Screen with nothing chosen starts on a house preset (not all ~11,800 stocks); "All stocks" is one click away (all=1).
  if (!st.filters.length && !st.legacy && !st.all && ![...params.keys()].some((k) => ["sort", "cols", "offset"].includes(k))) {
    st.filters = TEMPLATES[DEFAULT_PRESET][3].map(fromParam); st.sort = TEMPLATES[DEFAULT_PRESET][4];
  }
  container.innerHTML = subTabs(IDEAS_TABS, "#/screen") + pageHead("Screen", "Every listed US stock from the nightly Finviz pull. Add filters, sort any column, and click a ticker to open its research page.", copyLinkHtml())
    + `<div class="page-pad">${nlBox()}<div class="filter-chips screen-chips" id="screen-chips"></div><div id="screen-editor-slot"></div>
    <div class="screen-templates" id="screen-templates"></div>
    <div class="screen-tools"><div class="seg seg-sm" role="group" aria-label="Columns">${COLSETS.map(([k, label]) => `<button type="button" class="seg-btn" data-cols="${k}" aria-pressed="${st.cols === k}">${label}</button>`).join("")}</div>
    <label class="screen-universe small"><input type="checkbox" id="screen-universe" ${st.universe === "all" ? "checked" : ""}> Include ETFs and funds</label>
    <div class="toolbar screen-views" id="screen-views"></div></div>
    <div id="screen-out">${skeleton("rows", { rows: 6 })}</div></div>`;
  let meta, out = null, seq = 0;
  try {
    const info = await api("/api/data/screen-fields");
    meta = { ...info, groups: [...new Set(info.fields.map((f) => f.group))], byKey: Object.fromEntries(info.fields.map((f) => [f.key, f])) };
  } catch (err) { container.querySelector("#screen-out").innerHTML = errorState({ title: "Couldn't load the screener.", detail: err.message }); return; }

  const chipsEl = container.querySelector("#screen-chips"), slot = container.querySelector("#screen-editor-slot"), outEl = container.querySelector("#screen-out");
  const tplEl = container.querySelector("#screen-templates");
  tplEl.addEventListener("click", (e) => {
    const b = e.target.closest("[data-tpl]");
    if (!b) return;
    const [, , , f, sort] = TEMPLATES[Number(b.dataset.tpl)];
    const cols = f.some((x) => /Score:/.test(x)) ? "scores" : st.cols;
    Object.assign(st, { filters: f.map(fromParam), legacy: null, sort, cols, editing: null, limit: 100 });
    container.querySelectorAll("[data-cols]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.cols === st.cols)));
    run();
  });
  tplEl.addEventListener("click", (e) => {
    if (!e.target.closest("[data-all-stocks]")) return;
    Object.assign(st, { filters: [], legacy: null, sort: "-marketCap", editing: null, limit: 100 });
    run();
  });
  const isDefault = () => st.filters.map(toParam).join("&") === TEMPLATES[DEFAULT_PRESET][3].join("&");
  const paintFilters = () => {
    const lists = `<a class="small" href="#/screener" title="Companies that competitors-of-holdings lists point to">Peer ideas</a> · <a class="small" href="#/forced-sellers" title="Stocks under pressure from index changes, spin-offs or redemptions">Forced sellers</a>`;
    // With a screen showing (the starting preset included), the goal cards fold into one line; open on the starting preset.
    const gallery = startGallery(meta);
    tplEl.innerHTML = st.filters.length
      ? `${gallery ? `<details class="screen-start-fold" ${isDefault() ? "open" : ""}><summary class="small">Start from a goal instead</summary>${gallery}</details>` : ""}<p class="small"><span class="muted">Other lists:</span> ${lists} · <button type="button" class="btn-link small" data-all-stocks>Show all stocks</button></p>`
      : `${gallery}<p class="small"><span class="muted">Other lists:</span> ${lists}</p>`;
    chipsEl.innerHTML = chips(st, meta, out);
    slot.innerHTML = editor(st, meta);
    const form = slot.querySelector("#screen-editor");
    if (form) (form.querySelector("input[name=lo], .screen-enum-search, input[name=v]") || form.querySelector("select[name=field]"))?.focus();
  };
  const sortState = { key: "", dir: -1 };
  const run = async ({ keepOffset = false } = {}) => {
    if (!keepOffset) st.offset = 0;   // any change to the screen starts again at the first page
    const my = ++seq;
    Object.assign(sortState, { key: st.sort.replace(/^-/, ""), dir: st.sort.startsWith("-") ? -1 : 1 });
    const q = queryOf(st, { forUrl: true });
    history.replaceState(null, "", `#/screen${q ? `?${q}` : ""}`);   // shareable link to this exact screen
    outEl.setAttribute("aria-busy", "true");
    try {
      const res = await api(`/api/data/screen?${queryOf(st)}`);
      if (my !== seq) return;
      out = res;
      if (!res.rows.length && res.matched && st.offset) { st.offset = 0; return run({ keepOffset: true }); }   // a stale ?offset= past the end
      if (st.legacy) { st.filters = res.filters; st.legacy = null; history.replaceState(null, "", `#/screen?${queryOf(st, { forUrl: true })}`); }
      outEl.innerHTML = summary(st, out) + results(st, meta, out);
      bindPullNow(outEl, run);
    } catch (err) {
      if (my === seq) outEl.innerHTML = errorState({ title: "Couldn't run the screen.", detail: err.message });
    }
    outEl.removeAttribute("aria-busy");
    paintFilters();
  };

  chipsEl.addEventListener("click", (e) => {
    const rm = e.target.closest("[data-remove]"), ed = e.target.closest("[data-edit]");
    if (e.target.closest("[data-clear]")) { st.filters = []; st.editing = null; run(); return; }
    if (rm) { st.filters.splice(Number(rm.dataset.remove), 1); st.editing = null; run(); return; }
    if (ed) { const v = ed.dataset.edit === "new" ? "new" : Number(ed.dataset.edit); st.editing = st.editing === v ? null : v; st.draftField = null; paintFilters(); }
  });
  slot.addEventListener("change", (e) => {
    if (e.target.name === "field") { st.draftField = e.target.value; paintFilters(); }
  });
  slot.addEventListener("input", (e) => {
    if (e.target.classList.contains("screen-field-search")) {
      const q = e.target.value.trim().toLowerCase(), sel = slot.querySelector("select[name=field]");
      sel.querySelectorAll("option[data-search]").forEach((o) => { o.hidden = !!q && !o.dataset.search.includes(q); });
      sel.querySelectorAll("optgroup").forEach((g) => { g.hidden = ![...g.querySelectorAll("option")].some((o) => !o.hidden); });
      sel.size = q ? Math.min(8, Math.max(2, [...sel.querySelectorAll("option[data-search]")].filter((o) => !o.hidden).length + 1)) : 0;
      return;
    }
    if (!e.target.classList.contains("screen-enum-search")) return;
    const q = e.target.value.trim().toLowerCase();
    slot.querySelectorAll(".screen-enum label").forEach((l) => { l.hidden = !!q && !l.textContent.toLowerCase().includes(q); });
  });
  slot.addEventListener("click", (e) => {
    if (e.target.closest("[data-cancel]")) { st.editing = null; st.draftField = null; paintFilters(); chipsEl.querySelector(".screen-add")?.focus(); return; }
    const pick = e.target.closest("[data-pick-lo]");
    if (pick) { const f = slot.querySelector("#screen-editor"); const def = meta.byKey[st.draftField || st.filters[st.editing]?.field]; f.lo.value = pick.dataset.pickLo ? inputVal(def, Number(pick.dataset.pickLo)) : ""; f.hi.value = pick.dataset.pickHi ? inputVal(def, Number(pick.dataset.pickHi)) : ""; return; }
    const size = e.target.closest("[data-size]");
    if (size) { const f = slot.querySelector("#screen-editor"); const mc = meta.byKey.marketCap; f.lo.value = size.dataset.lo ? inputVal(mc, Number(size.dataset.lo)) : ""; f.hi.value = size.dataset.hi ? inputVal(mc, Number(size.dataset.hi)) : ""; }
  });
  slot.addEventListener("submit", (e) => {
    e.preventDefault();
    const def = meta.byKey[st.draftField || st.filters[st.editing]?.field];
    if (!def) return;
    const f = readEditor(e.target, def);
    if (f.error) { toast(f.error, { type: "error" }); return; }
    if (st.editing === "new") st.filters.push(f); else st.filters[st.editing] = f;
    st.editing = null; st.draftField = null; st.limit = 100;
    run();
  });
  outEl.addEventListener("click", (e) => {
    const rm = e.target.closest("[data-remove]");
    if (rm) { st.filters.splice(Number(rm.dataset.remove), 1); run(); }
    const pg = e.target.closest("[data-page]");
    if (pg) { st.offset = Math.max(0, st.offset + (pg.dataset.page === "next" ? st.limit : -st.limit)); run({ keepOffset: true }).then(() => outEl.scrollIntoView({ block: "start", behavior: "smooth" })); }
  });
  bindCopyLink(container);
  bindTableTools(outEl, {
    id: "screen", filename: "pif-screen",
    columns: () => columnsFor(st, meta).map((f) => ({ key: f.key, label: f.label })),
    shown: () => [{ key: "symbol", label: "Ticker" }, ...visibleColumns("screen", columnsFor(st, meta)).map((f) => ({ key: f.key, label: f.label }))],   // only fields already on screen
    rows: () => out?.rows || [],
    onChange: () => { outEl.innerHTML = summary(st, out) + results(st, meta, out); },
  });
  bindSort(outEl, sortState, () => { st.sort = `${sortState.dir === -1 ? "-" : ""}${sortState.key}`; run(); });
  container.querySelector(".screen-tools .seg").addEventListener("click", (e) => {
    const b = e.target.closest("[data-cols]");
    if (!b) return;
    st.cols = b.dataset.cols;
    container.querySelectorAll("[data-cols]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    run();
  });
  container.querySelector("#screen-universe").addEventListener("change", (e) => { st.universe = e.target.checked ? "all" : "stocks"; run(); });
  const nlForm = container.querySelector("#screen-nl"), nlNoteEl = container.querySelector("#screen-nl-note");
  if (nlForm) {
    nlNoteEl.innerHTML = nlNote(null);
    const ask = async (text) => {
      const btn = nlForm.querySelector("button");
      btn.disabled = true; nlNoteEl.innerHTML = `<span class="muted small">Reading your request…</span>`;
      try {
        const r = await api("/api/data/screen-nl", { method: "POST", body: JSON.stringify({ text, current: st.filters.map(toParam) }) });
        nlNoteEl.innerHTML = nlNote(r);
        if (r.isScreen && r.filters.length) {
          Object.assign(st, { filters: r.filters, legacy: null, editing: null, limit: 100 });
          if (r.sort) st.sort = r.sort;
          await run();
        }
      } catch (err) { nlNoteEl.innerHTML = `<p class="small">${esc(err.message)}</p>`; }
      btn.disabled = false;
    };
    nlForm.addEventListener("submit", (e) => { e.preventDefault(); const t = nlForm.text.value.trim(); if (t) ask(t); });
    nlNoteEl.addEventListener("click", (e) => { const ex = e.target.closest("[data-example]"); if (ex) { nlForm.text.value = ex.dataset.example; ask(ex.dataset.example); } });
  }
  views(container, st, run);
  await run({ keepOffset: true });
}
