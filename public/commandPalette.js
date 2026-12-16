// Command palette: Cmd/Ctrl+K from anywhere. Jump to a page, one of the fund's holdings, or any ticker.
import { api, esc, can, toast, invalidateContext } from "./shared.js";
import { paletteEntries } from "./nav.js";
import { parseVerb, addRecent, recentFor, readRecents, writeRecents } from "./ui/verbs.js";

// Pages are generated from the nav manifest (nav.js), so the palette can't drift from the nav.
// Entries gated "ai" are only offered to members with AI access (and only once you type); "admin" ones to admins.
const ENTRIES = paletteEntries();
export const PAGES = ENTRIES.filter(([, , , gate]) => !gate);
export const AGENT_PAGES = ENTRIES.filter(([, , , gate]) => gate === "ai" || gate === "admin");

// Agents, runs and conversations matching the text (fetched as you type, cached per query).
const agentHits = new Map();
async function loadAgentHits(q) {
  if (!can("ai") || agentHits.has(q)) return;
  agentHits.set(q, null);
  try { agentHits.set(q, await api(`/api/agents-hub/search?q=${encodeURIComponent(q)}`)); } catch { agentHits.set(q, { agents: [], runs: [], threads: [] }); }
}

let root = null;
let holdings = null;
let opener = null;
let lists = null; // editable lists, for "add NVDA to <list>"

async function loadLists() {
  if (lists || !can("member")) return lists || [];
  try { lists = (await api("/api/watchlists")).filter((l) => l.canEdit && l.kind !== "holdings"); } catch { lists = []; }
  return lists;
}
const recents = () => (typeof localStorage === "undefined" ? [] : readRecents(localStorage));
// Remember the page just opened (last 8), so the palette can offer it again.
function rememberPage() {
  setTimeout(() => {
    const r = recentFor(location.hash, document.title.replace(/\s*·\s*Pitzer Investment Fund$/, ""));
    if (r) writeRecents(localStorage, addRecent(recents(), r));
  }, 500);
}

async function loadHoldings() {
  if (holdings) return holdings;
  try { holdings = (await api("/api/positions")).map((p) => p.symbol); } catch { holdings = []; }
  return holdings;
}

function results(q) {
  const t = q.trim().toLowerCase();
  const out = [];
  if (!t) for (const r of recents()) out.push({ group: "Recents", label: r.label, hint: r.hint, href: r.href });
  const v = parseVerb(q, (lists || []).map((l) => l.name));
  if (v && can("member") && (!v.trade || can("trade"))) {
    const list = v.list ? lists.find((l) => l.name === v.list) : null;
    out.push({ group: "Actions", label: v.label, hint: v.verb === "add" ? "list" : undefined, href: v.href, addTo: list ? { list, symbol: v.symbol } : null, pickList: v.verb === "add" && !list ? v.symbol : null });
  }
  const match = (s) => !t || s.toLowerCase().includes(t);
  for (const [name, href, kw] of PAGES) if (match(`${name} ${kw}`)) out.push({ group: "Go to", label: name, href });
  if (can("ai")) {
    if (t && !/^[a-z0-9.\-^=]{1,6}$/i.test(q.trim())) out.unshift({ group: "Ask", label: `Ask PIF: ${q.trim()}`, ask: q.trim() });
    for (const [name, href, kw, gate] of AGENT_PAGES) if (t && can(gate) && match(`${name} ${kw}`)) out.push({ group: "Agents", label: name, href });
    const hits = agentHits.get(t.slice(0, 60));
    for (const a of hits?.agents || []) {
      out.push({ group: "Agents", label: `Ask ${a.name}…`, hint: `@${a.slug}`, askFill: `@${a.slug} ` });
      out.push({ group: "Agents", label: `Open ${a.name}`, hint: a.kind === "builtin" ? "built-in" : "agent", href: `#/agents/a/${encodeURIComponent(a.slug)}` });
    }
    for (const r of hits?.runs || []) out.push({ group: "Runs", label: `${r.agent?.name || r.workflow}${r.symbol ? ` · ${r.symbol}` : ""}`, hint: `run #${r.id}`, href: `#/agents/runs/${r.id}` });
    for (const th of hits?.threads || []) out.push({ group: "Conversations", label: th.title, hint: "Ask PIF", href: `#/agents/ask?thread=${th.id}` });
  }
  if (t) {
    const sym = q.trim().toUpperCase().replace(/[^A-Z0-9.\-^=]/g, "");
    const held = (holdings || []).filter((s) => s.toLowerCase().startsWith(t)).sort((a, b) => (b === sym) - (a === sym) || a.localeCompare(b));
    const rows = held.map((s) => ({ group: "Holdings", label: s, hint: "Research", href: `#/research/${encodeURIComponent(s)}/overview` }));
    if (sym && /^[A-Za-z0-9.\-^=]{1,10}$/.test(q.trim()) && !held.includes(sym)) rows.push({ group: "Research", label: `Research ${sym}`, href: `#/research/${encodeURIComponent(sym)}/overview` });
    // A typed ticker (a holding, or written in capitals) is the first row, so Enter opens it; plain words keep pages first.
    const tickerFirst = held.includes(sym) || (q.trim() === q.trim().toUpperCase() && /^[A-Z0-9.\-^=]{1,6}$/.test(q.trim()));
    if (tickerFirst) out.unshift(...rows);
    else { const at = out.findIndex((r) => ["Agents", "Runs", "Conversations"].includes(r.group)); out.splice(at < 0 ? out.length : at, 0, ...rows); } // never behind an agent run
  }
  return out.slice(0, 16);
}

async function addToList(list, symbol) {
  try {
    await api(`/api/watchlists/${encodeURIComponent(list.key)}/items`, { method: "POST", body: JSON.stringify({ symbol, sourcedFrom: "command palette" }) });
    toast(`${symbol} added to ${list.name}.`);
    if (list.kind === "fund") invalidateContext();
  } catch (err) { toast(err.message, { type: "error" }); }
}

export function closePalette() {
  if (!root) return;
  root.remove();
  root = null;
  document.body.classList.remove("palette-open");
  if (opener && document.contains(opener)) opener.focus();
  opener = null;
}

export async function openPalette() {
  if (root) return;
  opener = document.activeElement;
  root = document.createElement("div");
  root.className = "palette-backdrop";
  root.innerHTML = `<div class="palette" role="dialog" aria-modal="true" aria-label="Quick find">
    <input class="palette-input" type="text" role="combobox" aria-expanded="true" aria-controls="paletteList" autocomplete="off" spellcheck="false" placeholder="Jump to a page or ticker, or try “pitch NVDA”, “add NVDA to…”" />
    <ul class="palette-list" id="paletteList" role="listbox"></ul>
    <div class="palette-foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>↵</kbd> open</span><span><kbd>esc</kbd> close</span></div>
  </div>`;
  document.body.append(root);
  document.body.classList.add("palette-open");
  const input = root.querySelector("input");
  const list = root.querySelector("ul");
  let items = [];
  let active = 0;
  const paint = () => {
    items = results(input.value);
    active = Math.min(active, Math.max(0, items.length - 1));
    let last = "";
    list.innerHTML = items.length ? items.map((r, i) => {
      const head = r.group !== last ? `<li class="palette-group" role="presentation">${esc(r.group)}</li>` : "";
      last = r.group;
      return `${head}<li id="pal-${i}" role="option" data-i="${i}" aria-selected="${i === active}"><span>${esc(r.label)}</span>${r.hint ? `<span class="palette-hint">${esc(r.hint)}</span>` : ""}</li>`;
    }).join("") : `<li class="palette-empty" role="presentation">Nothing matches “${esc(input.value)}”.</li>`;
    input.setAttribute("aria-activedescendant", items.length ? `pal-${active}` : "");
    list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  };
  const go = (r) => {
    if (!r) return;
    closePalette();
    if (r.addTo) { addToList(r.addTo.list, r.addTo.symbol); return; }
    if (r.pickList) { import("./listMenu.js").then(({ openListMenu }) => openListMenu(document.querySelector("#searchToggle, #jumpInput") || document.body, r.pickList)); return; }
    if (r.ask || r.askFill) { import("./ai.js").then(({ openAsk }) => openAsk(r.ask ? { question: r.ask, autoSubmit: true } : { question: r.askFill })); return; }
    location.hash = r.href;
  };
  let hitTimer = null;
  input.addEventListener("input", () => {
    active = 0; paint();
    clearTimeout(hitTimer);
    const q = input.value.trim().toLowerCase().slice(0, 60);
    if (q.length >= 2) hitTimer = setTimeout(() => loadAgentHits(q).then(() => { if (root && input.value.trim().toLowerCase().slice(0, 60) === q) paint(); }), 180);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); active = Math.min(items.length - 1, active + 1); paint(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); active = Math.max(0, active - 1); paint(); }
    else if (e.key === "Enter") { e.preventDefault(); go(items[active]); }
    else if (e.key === "Escape") { e.preventDefault(); closePalette(); }
    else if (e.key === "Tab") e.preventDefault(); // keep focus in the box
  });
  list.addEventListener("mousemove", (e) => { const li = e.target.closest("[data-i]"); if (li && +li.dataset.i !== active) { active = +li.dataset.i; paint(); } });
  list.addEventListener("click", (e) => { const li = e.target.closest("[data-i]"); if (li) go(items[+li.dataset.i]); });
  root.addEventListener("mousedown", (e) => { if (e.target === root) closePalette(); });
  paint();
  input.focus();
  Promise.all([loadHoldings(), loadLists()]).then(() => { if (root) paint(); });
}

export function initCommandPalette() {
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (root) closePalette(); else openPalette();
    }
  });
  window.addEventListener("hashchange", closePalette);
  window.addEventListener("hashchange", rememberPage);
  rememberPage();
}
