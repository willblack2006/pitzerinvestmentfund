// #/feed: the team feed page (WS7). #/feed/:filter for a saved view (holdings, followed, mine,
// members, agents, high), #/feed/t/:symbol for one ticker's room, #/feed/item/:id for one thread.
import { esc, api, can, pageHead, lockedHint, errorState, skeleton, toast, promptAction } from "../shared.js";
import { getView, setView } from "../ui/table.js";
import { mountFeed, mountRunning, filterBar, itemHtml, FILTERS } from "../feed/feedUi.js";

export const title = (p = {}) => (p.symbol ? `${p.symbol} room` : p.id ? "Feed thread" : "Team feed");

export async function mount(container, params = {}) {
  if (!can("member")) {
    container.innerHTML = pageHead("Team feed") + `<div class="toolbar">${lockedHint("Sign in to see what the team and its agents are doing.")}</div>`;
    return;
  }
  if (params.id) return mountThread(container, Number(params.id));
  if (params.symbol) return mountRoom(container, String(params.symbol).toUpperCase());
  const filter = FILTERS.some(([k]) => k === params.tab) ? params.tab : "all";
  renderFeedPage(container, { filter });
}

// Shared by the page and the Agents hub tab.
export async function renderFeedPage(container, { filter = "all", base = "#/feed", head = true } = {}) {
  container.innerHTML = (head ? pageHead("Team feed", "What every member and agent is doing, as it happens. Comment, react, or @ an agent to have it answer in the thread.",
    `<button type="button" class="btn btn-ghost btn-sm" id="feedMarkRead">Mark all read</button>`) : "")
    + `<div class="page-pad feed-page"><div class="feed-running hidden" id="feedRunning"></div><div id="feedFilters"></div><div id="feedStream"></div></div>`;
  const running = mountRunning(container.querySelector("#feedRunning"));
  const stream = container.querySelector("#feedStream");
  let ctl = null;
  const v = getView({ symbol: "", member: "" }, "feed");   // F2: facets live in the URL
  const q = { filter, symbol: String(v.symbol || "").toUpperCase(), member: String(v.member || "") };
  const start = () => { ctl?.destroy(); ctl = mountFeed(stream, { query: { filter: q.filter, symbol: q.symbol, member: q.member } }); };
  const prefs = await api("/api/prefs").catch(() => ({}));
  let views = prefs.feedViews || [], done = new Set(prefs.feedDone || []), saved = new Set(prefs.feedSaved || []);
  const savePref = (patch) => api("/api/prefs", { method: "PUT", body: JSON.stringify(patch) }).catch((err) => toast(err.message, { type: "error" }));
  const facets = await api("/api/feed/facets").catch(() => null);
  const drawFilters = () => {
    container.querySelector("#feedFilters").innerHTML = filterBar(q.filter, { base, facetsData: facets, symbol: q.symbol, memberId: q.member })
      + `<div class="filter-chips" aria-label="Saved feed views">${views.map((x, i) => `<span class="filter-chip" aria-pressed="false"><button type="button" class="btn-link" data-view="${i}">${esc(x.name)}</button> <button type="button" class="btn-link" data-view-del="${i}" aria-label="Delete view ${esc(x.name)}">×</button></span>`).join("")}${q.symbol || q.member ? `<button type="button" class="btn btn-ghost btn-sm" data-save-view>Save this filter as a view</button>` : ""}</div>`
      + `<p class="muted small feed-keys">Keys: j / k move, e done, s save, f reply. Anything you finish can be undone.</p>`;
    container.querySelector("[data-feed-symbol]")?.addEventListener("change", (e) => { q.symbol = e.target.value; setView({ symbol: q.symbol }, { symbol: "" }, "feed"); drawFilters(); start(); });
    container.querySelector("[data-feed-member]")?.addEventListener("change", (e) => { q.member = e.target.value; setView({ member: q.member }, { member: "" }, "feed"); drawFilters(); start(); });
  };
  drawFilters();
  container.querySelector("#feedFilters").addEventListener("click", async (e) => {
    const sv = e.target.closest("[data-save-view]"), use = e.target.closest("[data-view]"), del = e.target.closest("[data-view-del]");
    if (sv) {
      const name = (await promptAction({ title: "Name this view", label: "View name", value: q.symbol || "My view", maxLength: 60 })) || "";
      if (!name) return;
      views = [...views.filter((x) => x.name !== name), { name, filter: q.filter, symbol: q.symbol, member: q.member }];
      savePref({ feedViews: views }); drawFilters(); toast(`Saved view "${name}".`, { type: "success" });
    } else if (use) {
      const x = views[Number(use.dataset.view)];
      Object.assign(q, { filter: x.filter, symbol: x.symbol, member: x.member });
      setView({ symbol: q.symbol, member: q.member }, { symbol: "", member: "" }, "feed"); drawFilters(); start();
    } else if (del) { views.splice(Number(del.dataset.viewDel), 1); savePref({ feedViews: views }); drawFilters(); }
  });
  // F3: mark everything read, with Undo that restores the old watermark.
  container.querySelector("#feedMarkRead")?.addEventListener("click", async () => {
    const r = await api("/api/feed?limit=1").catch(() => null);
    if (!r?.items[0]) return;
    const before = r.lastReadId ?? 0;
    await api("/api/feed/read", { method: "POST", body: JSON.stringify({ lastReadId: r.items[0].id }) });
    window.dispatchEvent(new Event("pif:feed-read"));
    start();
    const prev = before;
    toast("Marked everything as read.", { action: { label: "Undo", onClick: async () => {
      await api("/api/feed/read", { method: "POST", body: JSON.stringify({ lastReadId: prev, reset: true }) });
      window.dispatchEvent(new Event("pif:feed-read")); start();
    } } });
  });
  // F1: triage keys on the focused post.
  const items = () => [...stream.querySelectorAll(".feed-item")].filter((x) => !x.hidden);
  const decorate = () => stream.querySelectorAll(".feed-item").forEach((el) => {
    const id = Number(el.dataset.item);
    el.hidden = done.has(id);
    el.classList.toggle("is-saved", saved.has(id));
    el.tabIndex = el.tabIndex < 0 ? 0 : el.tabIndex;
  });
  const mo = new MutationObserver(decorate); mo.observe(stream, { childList: true, subtree: true });
  const onKey = (e) => {
    if (!container.isConnected) { document.removeEventListener("keydown", onKey); mo.disconnect(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable || document.querySelector("dialog[open], .palette")) return;
    const list = items();
    const cur = e.target.closest?.(".feed-item");
    const idx = cur ? list.indexOf(cur) : -1;
    if (e.key === "j" || e.key === "k") {
      const next = list[Math.max(0, Math.min(list.length - 1, idx + (e.key === "j" ? 1 : -1)))];
      if (next) { next.focus(); next.scrollIntoView({ block: "nearest" }); e.preventDefault(); }
      return;
    }
    if (!cur || !["e", "s", "f"].includes(e.key)) return;
    const id = Number(cur.dataset.item);
    e.preventDefault();
    if (e.key === "e") {
      done.add(id); cur.hidden = true; savePref({ feedDone: [...done] });
      (list[idx + 1] || list[idx - 1])?.focus();
      toast("Marked done.", { action: { label: "Undo", onClick: () => { done.delete(id); decorate(); savePref({ feedDone: [...done] }); cur.focus(); } } });
    } else if (e.key === "s") {
      const was = saved.has(id);
      was ? saved.delete(id) : saved.add(id); decorate(); savePref({ feedSaved: [...saved] });
      toast(was ? "Removed from saved." : "Saved.", { action: { label: "Undo", onClick: () => { was ? saved.add(id) : saved.delete(id); decorate(); savePref({ feedSaved: [...saved] }); } } });
    } else if (e.key === "f") cur.querySelector("[data-toggle-thread]")?.click();
  };
  document.addEventListener("keydown", onKey);
  start();
  return { destroy: () => { ctl?.destroy(); running.stop(); } };
}

// One ticker's room: the feed filtered to the ticker, with links to its pages on the side.
function mountRoom(container, symbol) {
  container.innerHTML = pageHead(`${esc(symbol)} room`, `Everything the team and its agents posted about ${esc(symbol)}. <a href="#/feed">Whole feed</a>`)
    + `<div class="page-pad feed-room"><div id="roomStream"></div>
      <aside class="panel feed-room-side" aria-label="${esc(symbol)} links">
        <h3>${esc(symbol)}</h3>
        <ul class="feed-room-links">
          <li><a href="#/research/${encodeURIComponent(symbol)}">Research overview</a></li>
          <li><a href="#/research/${encodeURIComponent(symbol)}/thesis">Thesis and tripwires</a></li>
          <li><a href="#/notes">Notes</a></li>
        </ul>
        <div id="roomDossier"></div>
      </aside></div>`;
  mountFeed(container.querySelector("#roomStream"), { query: { symbol }, compact: false, markRead: false, emptyText: { title: `Nothing on ${symbol} yet`, body: "Agent briefs, shared answers, pitches and trades on this ticker will collect here." } });
  // "What our agents know" (WS5) when it exists.
  import("./research/dossierCard.js").then((m) => (m.renderDossierCard || m.default)?.(container.querySelector("#roomDossier"), symbol)).catch(() => {});
}

// One item with its thread open (links from notifications land here).
async function mountThread(container, id) {
  container.innerHTML = pageHead("Feed thread", `<a href="#/feed">Back to the team feed</a>`) + `<div class="page-pad feed-page" id="threadBody">${skeleton("cards", { rows: 1 })}</div>`;
  const body = container.querySelector("#threadBody");
  try { await api(`/api/feed/${id}`); } catch (err) { body.innerHTML = errorState({ title: "That post isn't there.", detail: "It may have been removed, or it belongs to a private agent." }); return; }
  const ctl = mountFeed(body, { query: { before: id + 1, limit: 1 }, compact: true, markRead: false, single: true });
  ctl.openThread(id);
}

export { itemHtml };
