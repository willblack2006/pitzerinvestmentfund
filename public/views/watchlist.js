import { tableToolsHtml, bindTableTools, copyLinkHtml, bindCopyLink, getView, setView } from "../ui/table.js";
import { sortHeader, bindSort as bindSortKit } from "../shared.js";
import { esc, api, fmtUSD, fmtPct, signed, can, toast, confirmAction, lockedHint, pageHead, icon as svgIcon, subTabs, invalidateContext, loadSession, errorState, bindRetry, skeleton, emptyState } from "../shared.js";
import { IDEAS_TABS } from "./screener.js";
import { openPositionDialog } from "./holdings.js";
import { crowdingPanelHtml, loadCrowdingPanel } from "./crowdingPanel.js";
import { notFound, outage } from "../ui/states.js";
import { noteCounts, noteMarker } from "../notes.js";
import { bindSwipeRows } from "../ui/swipeRows.js";
import { bulkCheck, bulkHead, bulkBarHtml, bindBulk } from "../ui/bulkBar.js";

export const title = "Watchlists";

// Lists: Fund holdings (default, automatic), Fund watchlist, your Following list, and lists
// members make: private, or shared with the club (anyone can add to a shared list).
let lists = [];
let current = null; // { list, items }
let quotes = {};
let quotesFailed = false;
let noteMap = {};
let showNew = false;
let order = {};   // hand-ordered lists (prefs.listOrder): { listKey: [symbols] }
const sort = { key: "", dir: 1 };   // key: symbol | price | day | added; "" keeps the list's own order
const sortedItems = () => {
  if (!sort.key) {
    const o = order[current.list.key];
    if (!o?.length) return current.items;
    const pos = new Map(o.map((s, i) => [s, i]));
    return [...current.items].sort((a, b) => (pos.get(a.symbol) ?? 1e6) - (pos.get(b.symbol) ?? 1e6));
  }
  const val = (r) => (sort.key === "symbol" ? r.symbol : sort.key === "price" ? quotes[r.symbol]?.price : sort.key === "day" ? quotes[r.symbol]?.changePct : r.addedAt);
  return [...current.items].sort((a, b) => {
    const x = val(a), y = val(b);
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;   // blanks last
    return (typeof x === "number" ? x - y : String(x).localeCompare(String(y))) * sort.dir;
  });
};
const WL_COLS = () => [
  { key: "symbol", label: "Ticker", value: (r) => r.symbol },
  { key: "price", label: "Price", value: (r) => quotes[r.symbol]?.price ?? null },
  { key: "day", label: "Day %", value: (r) => quotes[r.symbol]?.changePct ?? null },
  { key: "note", label: "Note", value: (r) => r.note || "" },
  { key: "added", label: "Added", value: (r) => (r.addedAt ? r.addedAt.slice(0, 10) : "") },
  { key: "addedBy", label: "Added by", value: (r) => r.addedBy || "" },
];

const icon = (l) => svgIcon(l.kind === "holdings" ? "briefcase" : l.kind === "fund" ? "eye" : l.kind === "following" ? "star-filled" : l.visibility === "club" ? "users" : "lock");
const who = (l) => (l.kind === "custom" ? (l.visibility === "club" ? `Shared with the club${l.owner ? ` · made by ${l.mine ? "you" : l.owner}` : ""}` : "Only you can see this") : "");

function picker(activeKey) {
  const group = (label, items) => (items.length ? `<p class="list-group-label">${esc(label)}</p>${items.map((l) => `
    <a class="list-tab" href="#/watchlist/${encodeURIComponent(l.key)}" ${l.key === activeKey ? 'aria-current="page"' : ""}>
      <span class="list-tab-icon">${icon(l)}</span><span class="list-tab-name">${esc(l.name)}</span><span class="list-count">${l.count}</span>
    </a>`).join("")}` : "");
  return `<nav class="list-picker" aria-label="Lists">
    ${group("Fund", lists.filter((l) => l.kind === "holdings" || l.kind === "fund"))}
    ${group("Yours", lists.filter((l) => l.kind === "following" || (l.kind === "custom" && l.mine)))}
    ${group("Shared by others", lists.filter((l) => l.kind === "custom" && !l.mine))}
    ${can("member") ? `<button type="button" class="btn btn-ghost btn-sm list-new-btn" id="newListBtn" aria-expanded="${showNew}">+ New list</button>` : ""}
  </nav>`;
}

function newListForm() {
  return `<form id="newListForm" class="panel new-list ${showNew ? "" : "hidden"}" novalidate>
    <h3>New list</h3>
    <label class="field-inline">Name <input name="name" maxlength="60" required placeholder="e.g. Consumer names, Earnings plays" /></label>
    <fieldset class="vis-choice"><legend class="sr-only">Who can see it</legend>
      <label class="check"><input type="radio" name="visibility" value="private" checked /> ${svgIcon("lock", { size: 14 })} Private: only you</label>
      <label class="check"><input type="radio" name="visibility" value="club" /> ${svgIcon("users", { size: 14 })} Shared: everyone in the club can see it and add to it</label>
    </fieldset>
    <label class="field-inline">Description <input name="description" maxlength="300" placeholder="Optional" /></label>
    <div><button class="btn btn-primary btn-sm">Create list</button> <button type="button" class="btn btn-ghost btn-sm" id="cancelNew">Cancel</button></div>
  </form>`;
}

function listHead() {
  const l = current.list;
  const meta = lists.find((x) => x.key === l.key) || l;
  return `<div class="list-head">
    <div>
      <h3 id="listTitle"><span class="list-title-icon">${icon(meta)}</span> ${esc(meta.name)}</h3>
      <p class="muted small">${esc(meta.description || "")}${meta.description && who(meta) ? " · " : ""}${esc(who(meta))}</p>
    </div>
    ${meta.canManage ? `<div class="row-actions">
      <button type="button" class="btn btn-ghost btn-sm" data-act="rename">Rename</button>
      ${meta.mine ? `<button type="button" class="btn btn-ghost btn-sm" data-act="visibility">${meta.visibility === "club" ? "Make private" : "Share with the club"}</button>` : ""}
      <button type="button" class="btn btn-danger btn-sm" data-act="delete">Delete list</button>
    </div>` : ""}
  </div>
  ${meta.canEdit ? `<form id="addItemForm" class="inline-form add-item" novalidate>
    <label class="sr-only" for="addSym">Ticker to add</label><input id="addSym" name="symbol" data-ticker placeholder="Ticker" maxlength="400" autocomplete="off" autocapitalize="characters" style="width:160px" title="Type a ticker, or paste several: AAPL MSFT NVDA" />
    ${meta.kind === "following" ? "" : `<label class="sr-only" for="addNote">Note</label><input id="addNote" name="note" placeholder="Why it's here (optional)" maxlength="200" />`}
    <button class="btn btn-primary btn-sm">Add</button>
  </form>` : current.list.kind === "holdings" ? "" : !can("member") ? lockedHint("Sign in to make your own lists and add to shared ones.") : ""}`;
}

function rowsHtml() {
  const l = current.list;
  const editable = (lists.find((x) => x.key === l.key) || l).canEdit;
  const trader = can("trade") && l.kind !== "holdings";
  const dated = current.items.some((i) => i.addedAt);
  const canDrag = !sort.key && can("member") && current.items.length > 1;
  return sortedItems().map((r) => {
    const q = quotes[r.symbol];
    return `<tr class="row-link" tabindex="0" data-href="#/research/${encodeURIComponent(r.symbol)}" ${canDrag ? `draggable="true" data-sym="${esc(r.symbol)}"` : ""}>
      ${can("member") ? bulkCheck(r.symbol) : ""}<th scope="row" class="left"><a class="symbol-cell" href="#/research/${encodeURIComponent(r.symbol)}">${esc(r.symbol)}</a>${noteMarker(r.symbol, noteMap)}</th>
      <td data-label="Price">${q ? fmtUSD(q.price) : `<span class="muted">—</span>`}</td>
      <td data-label="Day">${q?.changePct != null ? signed(q.changePct, fmtPct(q.changePct)) : `<span class="muted">—</span>`}</td>
      <td class="left muted small" data-label="Note">${esc(r.note || "—")}</td>
      ${dated ? `<td class="left small">${r.addedAt ? esc(r.addedAt.slice(0, 10)) : "—"}${r.addedBy ? `<div class="muted">${esc(r.addedBy)}</div>` : ""}</td>` : ""}
      <td><div class="row-actions">
        ${trader ? `<button class="btn btn-ghost btn-sm" data-buy="${esc(r.symbol)}" aria-label="Add ${esc(r.symbol)} to the fund's holdings">Add to holdings</button>` : ""}
        ${editable ? `<button class="btn btn-danger btn-sm" data-remove="${esc(r.symbol)}" aria-label="Remove ${esc(r.symbol)} from ${esc(l.name)}">Remove</button>` : ""}
      </div></td></tr>`;
  }).join("");
}

function emptyHtml() {
  const k = current.list.kind;
  if (k === "holdings") return `<p class="muted page-pad">The fund doesn't own anything yet.</p>`;
  if (k === "following") return emptyState({ icon: "eye", title: "You're not following anything yet", body: "Add a ticker above, or use Follow on any company's research page. Followed tickers show up in \"For you\" on Today." });
  if (k === "fund") return emptyState({ icon: "star", title: "Nothing on the fund watchlist yet", body: "Add candidates from the Screener or any research page, then build the thesis before pitching.", action: { label: "Find ideas in the Screener", href: "#/screen" } });
  return emptyState({ icon: "star", title: "This list is empty", body: "Add a ticker above, or use \"Lists\" on any company's research page." });
}

function renderList(container) {
  const box = container.querySelector("#listBody");
  if (!box) return;
  box.innerHTML = `${listHead()}
    ${current.items.length && can("member") ? bulkBarHtml({ move: !!(lists.find((x) => x.key === current.list.key) || current.list).canEdit }) : ""}
    ${current.items.length && !sort.key && can("member") && current.items.length > 1 ? `<p class="muted small">Drag rows to reorder; your order is saved.</p>` : ""}
    ${current.items.length ? `<div class="table-head-tools"><span></span>${tableToolsHtml({ chooser: false })}</div><div class="table-wrap"><table class="kit-table card-rows">
      <caption class="sr-only">${esc(current.list.name)}</caption>
      <thead><tr>${can("member") ? bulkHead() : ""}${sortHeader("symbol", "Ticker", sort, { align: "left" })}${sortHeader("price", "Price", sort)}${sortHeader("day", "Day", sort)}<th scope="col" class="left">${current.list.kind === "holdings" ? "Position" : "Note"}</th>${current.items.some((i) => i.addedAt) ? sortHeader("added", "Added", sort, { align: "left" }) : ""}<th scope="col"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>${rowsHtml()}</tbody></table></div>` : emptyHtml()}`;
  if (current.items.length && can("member")) {
    const meta = lists.find((x) => x.key === current.list.key) || current.list;
    bindBulk(box, { move: !!meta.canEdit, fromKey: current.list.key, onMoved: () => loadList(container, current.list.key) });
  }
  if (quotesFailed) {
    box.insertAdjacentHTML("afterbegin", `<div id="quotesBanner">${outage("The price source", { retryId: "quotes", detail: "Prices and day changes are blank because the quotes could not be fetched." })}</div>`);
    bindRetry(box, "quotes", () => { quotesFailed = false; loadQuotes(container, current.list.key); });
  }
}

function loadQuotes(container, key) {
  if (!current?.items.length) return;
  api(`/api/quotes?symbols=${encodeURIComponent(current.items.map((r) => r.symbol).join(","))}`)
    .then((r) => { quotes = r.quotes || {}; quotesFailed = false; if (current?.list.key === key) renderList(container); })
    .catch(() => { quotesFailed = true; if (current?.list.key === key) renderList(container); });
}

async function loadList(container, key) {
  const box = container.querySelector("#listBody");
  box.innerHTML = skeleton("rows", { label: "Loading the list" });
  try {
    current = await api(`/api/watchlists/${encodeURIComponent(key)}`);
  } catch (err) {
    box.innerHTML = err.code === "signin_required"
      ? errorState({ title: "Sign in to see members' lists." })
      : errorState({ title: "Couldn't load this list.", detail: err.message, retryId: "list" });
    bindRetry(box, "list", () => loadList(container, key));
    return;
  }
  quotes = {};
  quotesFailed = false;
  if (can("member")) order = (await api("/api/prefs").catch(() => ({}))).listOrder || {};
  renderList(container);
  loadQuotes(container, key);
  const crowd = container.querySelector("#crowdWrap");
  crowd.innerHTML = key === "fund" && current.items.length ? crowdingPanelHtml("crowdPanel") : "";
  if (key === "fund" && current.items.length) loadCrowdingPanel("crowdPanel", "watchlist");
}

async function refreshLists(container, key) {
  lists = await api("/api/watchlists");
  container.querySelector("#pickerWrap").innerHTML = picker(key);
}

export async function mount(container, params = {}) {
  container.innerHTML = subTabs(IDEAS_TABS, "#/watchlist") + skeleton("rows", { label: "Loading watchlists" });
  try { lists = await api("/api/watchlists"); } catch (err) {
    container.innerHTML = subTabs(IDEAS_TABS, "#/watchlist") + pageHead("Watchlists") + errorState({ title: "Couldn't load watchlists.", detail: err.message, retryId: "page" });
    bindRetry(container, "page", () => mount(container, params));
    return;
  }
  if (params.key && !lists.some((l) => l.key === params.key)) {
    container.innerHTML = subTabs(IDEAS_TABS, "#/watchlist") + pageHead("Watchlists") + notFound("That list doesn't exist, or it isn't shared with you.", { href: "#/watchlist", label: "Back to Watchlists" });
    return;
  }
  const key = params.key || "holdings";
  const v0 = getView({ sort: "" }, "watchlist");   // #/watchlist/holdings?sort=-day
  sort.key = v0.sort.replace(/^-/, ""); sort.dir = v0.sort.startsWith("-") ? -1 : 1;
  container.innerHTML = `
    ${subTabs(IDEAS_TABS, "#/watchlist")}
    ${pageHead("Watchlists", "The fund's holdings and watchlist, your own lists, and lists members share with the club.", copyLinkHtml())}
    <div class="lists-layout">
      <div id="pickerWrap">${picker(key)}</div>
      <div class="lists-main">
        ${can("member") ? newListForm() : ""}
        <section id="listBody" aria-labelledby="listTitle"></section>
        <div id="crowdWrap"></div>
      </div>
    </div>`;
  noteCounts().then((m) => { noteMap = m; if (current) renderList(container); });
  await loadList(container, key);
  // Listen on this page's own wrapper (rebuilt on every visit), not the shared #view element.
  const root = container.querySelector(".lists-layout");
  if (!root) return;
  bindCopyLink(container);
  bindSwipeRows(root);
  bindTableTools(root, { id: "watchlist", filename: "pif-watchlist", columns: WL_COLS, shown: WL_COLS, rows: () => sortedItems() });
  bindSortKit(root, sort, () => { setView({ sort: sort.key ? `${sort.dir === -1 ? "-" : ""}${sort.key}` : "" }, { sort: "" }, "watchlist"); renderList(container); });

  // Drag to reorder (only while no column sort is active); the order is saved to your preferences.
  let dragSym = null;
  root.addEventListener("dragstart", (e) => { const r = e.target.closest?.("tr[data-sym]"); if (r) { dragSym = r.dataset.sym; e.dataTransfer.effectAllowed = "move"; } });
  root.addEventListener("dragover", (e) => { if (dragSym && e.target.closest("tr[data-sym]")) e.preventDefault(); });
  root.addEventListener("drop", async (e) => {
    const r = e.target.closest("tr[data-sym]");
    if (!dragSym || !r || r.dataset.sym === dragSym) return;
    e.preventDefault();
    const syms = sortedItems().map((i) => i.symbol).filter((s) => s !== dragSym);
    syms.splice(syms.indexOf(r.dataset.sym), 0, dragSym);
    dragSym = null;
    order = { ...order, [current.list.key]: syms };
    renderList(container);
    try { await api("/api/prefs", { method: "PUT", body: JSON.stringify({ listOrder: order }) }); } catch (err) { toast(err.message, { type: "error" }); }
  });

  // Whole row opens research. Links and buttons inside the row keep their own behavior.
  root.addEventListener("click", (e) => {
    const row = e.target.closest("tr[data-href]");
    if (!row || e.target.closest("a, button, input, select, textarea, label, .bulk-cell")) return;
    location.hash = row.dataset.href;
  });
  root.addEventListener("keydown", (e) => {
    const row = e.target.closest("tr[data-href]");
    if (e.key === "Enter" && row && e.target === row) location.hash = row.dataset.href;
  });

  root.addEventListener("click", async (e) => {
    if (e.target.closest("#newListBtn")) {
      showNew = !showNew;
      container.querySelector("#newListForm").classList.toggle("hidden", !showNew);
      e.target.closest("#newListBtn").setAttribute("aria-expanded", String(showNew));
      if (showNew) container.querySelector("#newListForm [name=name]").focus();
      return;
    }
    if (e.target.closest("#cancelNew")) { showNew = false; container.querySelector("#newListForm").classList.add("hidden"); return; }
    const l = current?.list;
    const meta = lists.find((x) => x.key === l?.key);
    const act = e.target.closest("[data-act]")?.dataset.act;
    try {
      if (act === "rename") {
        const h = container.querySelector("#listTitle");
        h.innerHTML = `<form id="renameForm" class="inline-form"><label class="sr-only" for="renameInput">List name</label><input id="renameInput" value="${esc(meta.name)}" maxlength="60" /><button class="btn btn-primary btn-sm">Save</button></form>`;
        container.querySelector("#renameInput").focus();
        container.querySelector("#renameForm").addEventListener("submit", async (ev) => {
          ev.preventDefault();
          try {
            await api(`/api/watchlists/${meta.id}`, { method: "PUT", body: JSON.stringify({ name: container.querySelector("#renameInput").value }) });
            await refreshLists(container, l.key); renderList(container);
          } catch (err) { toast(err.message, { type: "error" }); }
        });
      }
      if (act === "visibility") {
        const to = meta.visibility === "club" ? "private" : "club";
        const ok = await confirmAction({ title: to === "club" ? `Share "${meta.name}" with the club?` : `Make "${meta.name}" private?`, body: to === "club" ? "Everyone signed in will see it and can add or remove tickers. You stay the only one who can rename or delete it." : "Only you will see it. Tickers others added stay on it.", confirmLabel: to === "club" ? "Share" : "Make private" });
        if (!ok) return;
        await api(`/api/watchlists/${meta.id}`, { method: "PUT", body: JSON.stringify({ visibility: to }) });
        await refreshLists(container, l.key); renderList(container);
      }
      if (act === "delete") {
        const ok = await confirmAction({ title: `Delete "${meta.name}"?`, body: `Its ${meta.count} ticker${meta.count === 1 ? "" : "s"} come off this list (nothing else changes). This can't be undone.`, confirmLabel: "Delete list", danger: true });
        if (!ok) return;
        await api(`/api/watchlists/${meta.id}`, { method: "DELETE" });
        toast("List deleted.");
        location.hash = "#/watchlist/holdings";
      }
      const rm = e.target.closest("[data-remove]")?.dataset.remove;
      if (rm) {
        const item = current.items.find((i) => i.symbol === rm);
        await api(`/api/watchlists/${encodeURIComponent(l.key)}/items/${encodeURIComponent(rm)}`, { method: "DELETE" });
        if (l.kind === "fund") invalidateContext();
        if (l.kind === "following") loadSession();
        current.items = current.items.filter((i) => i.symbol !== rm);
        await refreshLists(container, l.key); renderList(container);
        toast(`${rm} removed from ${l.name}.`, { action: { label: "Undo", onClick: async () => {
          await api(`/api/watchlists/${encodeURIComponent(l.key)}/items`, { method: "POST", body: JSON.stringify({ symbol: rm, note: item?.note || "" }) });
          if (l.kind === "fund") invalidateContext();
          if (container.isConnected) { await refreshLists(container, l.key); await loadList(container, l.key); }
        } } });
      }
      const buy = e.target.closest("[data-buy]")?.dataset.buy;
      if (buy) openPositionDialog(null, { symbol: buy, notes: current.items.find((i) => i.symbol === buy)?.note || "" });
    } catch (err) { toast(err.message, { type: "error" }); }
  });

  root.addEventListener("submit", async (e) => {
    if (e.target.id === "newListForm") {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target).entries());
      try {
        const made = await api("/api/watchlists", { method: "POST", body: JSON.stringify(f) });
        showNew = false;
        toast(`Created "${made.name}".`, { type: "success" });
        location.hash = `#/watchlist/${made.id}`;
      } catch (err) { toast(err.message, { type: "error" }); }
    }
    if (e.target.id === "addItemForm") {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target).entries());
      const l = current.list;
      try {
        // Paste-many: "AAPL MSFT, NVDA" adds each one.
        const syms = [...new Set(String(f.symbol || "").toUpperCase().split(/[\s,;]+/).filter(Boolean))];
        if (syms.length > 1) {
          let ok = 0; const failed = [];
          for (const symbol of syms) {
            try { await api(`/api/watchlists/${encodeURIComponent(l.key)}/items`, { method: "POST", body: JSON.stringify({ symbol, note: f.note || "", sourcedFrom: "watchlists page" }) }); ok++; }
            catch (err) { failed.push(`${symbol} (${err.message.replace(/\.$/, "")})`); }
          }
          toast(`Added ${ok} of ${syms.length}.${failed.length ? ` Skipped: ${failed.join("; ")}` : ""}`, { type: failed.length ? "info" : "success", timeout: 9000 });
          if (l.kind === "fund") invalidateContext();
          if (l.kind === "following") loadSession();
          await refreshLists(container, l.key); await loadList(container, l.key);
          return;
        }
        await api(`/api/watchlists/${encodeURIComponent(l.key)}/items`, { method: "POST", body: JSON.stringify({ symbol: f.symbol, note: f.note || "", sourcedFrom: "watchlists page" }) });
        if (l.kind === "fund") invalidateContext();
        if (l.kind === "following") loadSession();
        await refreshLists(container, l.key);
        await loadList(container, l.key);
        container.querySelector("#addSym")?.focus();
      } catch (err) { toast(err.message, { type: "error" }); }
    }
  });
}
