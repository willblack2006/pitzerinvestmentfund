// Data health (admins): when each public-data collector last ran, whether it worked, and how
// big the market-data warehouse is. Route #/data-health. Server: routes/dataHealth.js.
import { esc, api, currentMember, pageHead, lockedHint, skeleton, errorState, toast } from "../shared.js";

export const title = "Data health";

const HEALTH = {
  ok: { dot: "is-done", text: "Working" },
  flaky: { dot: "is-watch", text: "Last run failed" },
  stale: { dot: "is-watch", text: "Behind schedule" },
  failing: { dot: "is-error", text: "Failing" },
  never: { dot: "", text: "Hasn't run yet" },
};
const STATUS = { ok: "Saved data", empty: "Nothing new", error: "Failed", running: "Running" };

function ago(iso) {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 36 * 3600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}
const every = (ms) => (ms >= 86400e3 ? `every ${Math.round(ms / 86400e3)} days`.replace("every 1 days", "daily") : ms >= 3600e3 ? `every ${Math.round(ms / 3600e3)} h` : `every ${Math.round(ms / 60e3)} min`);
const mb = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${(b / 1e6).toFixed(1)} MB`);
const num = (n) => Number(n || 0).toLocaleString();

function collectorRow(c) {
  const h = HEALTH[c.health] || HEALTH.never;
  const wk = c.week || {};
  const weekRows = (wk.ok?.rows || 0);
  const weekFails = wk.error?.runs || 0;
  const last = c.last;
  return `<tr>
    <th scope="row" class="left"><span class="status-dot ${h.dot}" aria-hidden="true"></span>
      <strong>${esc(c.label)}</strong><span class="muted small dh-sub">${c.sourceUrl ? `<a href="${esc(c.sourceUrl)}" target="_blank" rel="noopener">${esc(c.source)}</a>` : esc(c.source)} · ${every(c.everyMs)}</span></th>
    <td class="left" data-label="Health">${esc(h.text)}${c.failStreak > 1 ? ` <span class="muted small">(${c.failStreak} in a row)</span>` : ""}</td>
    <td class="left" data-label="Last run">${last ? `${esc(STATUS[last.status] || last.status)} <span class="muted small">${esc(ago(last.finished_at || last.started_at))}</span>` : "—"}
      ${last?.status === "error" && last.message ? `<span class="small dh-err">${esc(last.message)}</span>` : ""}</td>
    <td class="num" data-label="Latest data">${c.lastGood?.as_of ? esc(c.lastGood.as_of) : "—"}</td>
    <td class="num" data-label="Rows this week">${num(weekRows)}${weekFails ? ` <span class="muted small">· ${weekFails} failed</span>` : ""}</td>
    <td class="num dh-act"><button type="button" class="btn btn-ghost btn-sm" data-run="${esc(c.name)}" ${c.running ? "disabled" : ""}>${c.running ? "Running" : "Run now"}</button></td>
  </tr>`;
}

function runsList(runs, labels) {
  if (!runs.length) return `<p class="muted small">No runs yet. Collectors start a couple of minutes after the server boots.</p>`;
  return `<ol class="dh-runs">${runs.map((r) => `<li><span class="status-dot ${r.status === "ok" ? "is-done" : r.status === "error" ? "is-error" : r.status === "running" ? "is-running" : ""}" aria-hidden="true"></span>
    <span>${esc(labels[r.collector] || r.collector)}</span>
    <span class="muted small">${esc(STATUS[r.status] || r.status)}${r.rows ? ` · ${num(r.rows)} rows` : ""}${r.as_of ? ` · data for ${esc(r.as_of)}` : ""}${r.trigger === "manual" ? " · run by hand" : ""}</span>
    <span class="muted small dh-when">${esc(ago(r.started_at))}</span>
    ${r.message ? `<span class="small ${r.status === "error" ? "dh-err" : "muted"} dh-msg">${esc(r.message)}</span>` : ""}</li>`).join("")}</ol>`;
}

function render(container, s) {
  const labels = Object.fromEntries(s.collectors.map((c) => [c.name, c.label]));
  const bad = s.collectors.filter((c) => c.health !== "ok" && c.health !== "never").length;
  container.querySelector(".page-pad").innerHTML = `
    ${!s.scheduled ? `<p class="spend-banner is-warn">Collectors aren't scheduled on this server (COLLECTORS=off or the scheduler is disabled). They only run when started by hand here.</p>` : ""}
    <div class="trace-tiles">
      <div class="trace-tile"><span class="muted small">Collectors</span><strong>${s.collectors.length}</strong><span class="muted small">${bad ? `${bad} need${bad === 1 ? "s" : ""} a look` : "all on schedule"}</span></div>
      ${s.database ? `<div class="trace-tile"><span class="muted small">Database</span><strong>${s.database.driver === "postgres" ? "Postgres" : "SQLite"}</strong><span class="muted small">${s.database.driver === "postgres" ? `${s.database.migrations} migrations` : "the file on the disk"}</span></div>` : ""}
      ${s.database?.capBytes ? `<div class="trace-tile${s.database.warn ? " is-warn" : ""}"><span class="muted small">Database size</span><strong>${mb(s.database.bytes)}</strong><span class="muted small">${(s.database.pct * 100).toFixed(0)}% of ${mb(s.database.capBytes)}${s.database.warn ? ". Over 70%: raise the plan's storage or trim data." : ""}${s.database.tables?.length ? ` Biggest: ${esc(s.database.tables.slice(0, 3).map((t) => `${t.name} ${mb(t.bytes)}`).join(", "))}` : ""}</span></div>` : ""}
      ${s.checks ? `<div class="trace-tile"><span class="muted small">Nightly data checks</span><strong>${s.checks.ok ? "passing" : `${s.checks.failures} failing`}</strong><span class="muted small">${esc(s.checks.results.filter((r) => r.status === "fail" || r.status === "error" || r.status === "warn").map((r) => r.name).slice(0, 3).join("; ") || `${s.checks.results.length} checks, last ${String(s.checks.ranAt).slice(0, 16)}`)}</span></div>` : ""}
      <div class="trace-tile"><span class="muted small">Warehouse size</span><strong>${mb(s.warehouse.bytes)}</strong><span class="muted small">separate from member data</span></div>
      <div class="trace-tile"><span class="muted small">Stored data points</span><strong>${num(s.warehouse.seriesRows)}</strong><span class="muted small">across every series</span></div>
    </div>
    <section class="panel"><h3>Sources</h3>
      <div class="table-scroll dh-scroll"><table class="mini-table dh-table"><caption class="sr-only">Collectors</caption>
        <thead><tr><th scope="col" class="left">Source</th><th scope="col" class="left">Health</th><th scope="col" class="left">Last run</th><th scope="col" class="num">Latest data</th><th scope="col" class="num">Rows this week</th><th scope="col" class="num"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody>${s.collectors.map(collectorRow).join("")}</tbody></table></div>
      <p class="muted small">"Nothing new" is normal: most sources publish once a day, and a run in between finds nothing to save. "Behind schedule" means no successful run for longer than the source's usual gap.</p>
    </section>
    <section class="panel"><h3>Finviz universe</h3>
      <p class="muted small">Pulled once a weekday after the US close. If the first pull fails, the error shows here.</p>
      <button type="button" class="btn btn-sm" data-pull>Pull Finviz now</button>
      <button type="button" class="btn btn-sm" data-probe>Test screener, news, insider and price exports</button><div data-probe-out class="small"></div></section>
    <section class="panel"><h3>Nightly data checks</h3>
      <p class="muted small">Sanity checks on the stored data (units, duplicates, missing prices). They run every night; run them now to see the result straight away.</p>
      <button type="button" class="btn btn-sm" data-checks-run>Run data checks now</button></section>
    <section class="panel" data-evals><h3>Live checks</h3><p class="muted small">Loading</p></section>
    <section class="panel"><h3>Recent runs</h3>${runsList(s.runs, labels)}</section>`;
  loadEvals(container);
  container.querySelector("[data-pull]")?.addEventListener("click", async (e) => {
    const b = e.currentTarget; b.disabled = true; b.textContent = "Pulling";
    try { const r = await api("/api/admin/universe/pull", { method: "POST" }); toast(`Pulled ${num(r.rows)} stocks for ${r.day}.`, { type: "success" }); }
    catch (err) { toast(`Pull failed: ${err.message}`, { type: "error" }); }
    load(container);
  });
  container.querySelector("[data-checks-run]")?.addEventListener("click", async (e) => {
    const b = e.currentTarget; b.disabled = true; b.textContent = "Checking";
    try { const r = await api("/api/admin/data-checks/run", { method: "POST", body: "{}" }); toast(r.ok ? "All data checks pass." : `${r.failures} data check${r.failures === 1 ? "" : "s"} failing. See the tile above.`, { type: r.ok ? "success" : "error" }); }
    catch (err) { toast(`Checks failed: ${err.message}`, { type: "error" }); }
    load(container);
  });
  container.querySelector("[data-probe]")?.addEventListener("click", async (e) => {
    const b = e.currentTarget, out = container.querySelector("[data-probe-out]"); b.disabled = true;
    try {
      const r = await api("/api/admin/finviz/probe", { method: "POST" });
      out.innerHTML = Object.entries(r.exports).map(([k, x]) => `<p><strong>${esc(k)}</strong>: ${x.ok ? `works, ${x.rows} rows` : `problem: ${esc(x.error)}`}<br><span class="muted">Columns: ${esc(x.headers.join(", ") || "none")}</span>${x.unmapped?.length ? `<br><span class="muted">Not read by the screener: ${esc(x.unmapped.join(", "))}</span>` : ""}</p>`).join("");
    } catch (err) { out.textContent = `Test failed: ${err.message}`; }
    b.disabled = false;
  });
  container.querySelectorAll("[data-run]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true; b.textContent = "Running";
    try {
      const { run } = await api(`/api/admin/data-health/${encodeURIComponent(b.dataset.run)}/run`, { method: "POST" });
      toast(run.status === "error" ? `Failed: ${run.message || "unknown error"}` : run.status === "empty" ? "Ran. Nothing new to save." : `Saved ${num(run.rows)} rows.`, { type: run.status === "error" ? "error" : "success" });
    } catch (err) { toast(err.message, { type: "error" }); }
    load(container);
  }));
}

// Live checks (lib/evalLive.js): real model and real sources, findings as Markdown to triage.
const EV_STATUS = { pass: "passing", fail: "failing", error: "crashed", skip: "skipped" };
async function loadEvals(container) {
  const box = container.querySelector("[data-evals]");
  if (!box) return;
  let e;
  try { e = await api("/api/admin/evals"); } catch (err) { box.innerHTML = `<h3>Live checks</h3><p class="muted small">Couldn't load: ${esc(err.message)}</p>`; return; }
  const last = e.reports[0];
  box.innerHTML = `<h3>Live checks</h3>
    <p class="muted small">Runs the plain-English screener and "Why is it cheap?" against the real model, replays the agent golden cases, and checks Finviz and FINRA column names. Model spend stops at $${esc(String(e.maxUsd))} a run and counts toward the AI cap.${e.weekly ? " Also runs every Monday." : ""}${e.aiConfigured ? "" : " No OpenAI key is set, so the model checks will be skipped."}</p>
    <button type="button" class="btn btn-sm" data-evals-run ${e.running ? "disabled" : ""}>${e.running ? "Running, this takes a few minutes" : "Run live checks"}</button>
    ${last ? `<p class="small"><strong>Last run ${esc(String(last.startedAt).slice(0, 16).replace("T", " "))} UTC</strong> (${esc(last.trigger)}, $${Number(last.costUsd || 0).toFixed(3)}): ${last.counts.high} high, ${last.counts.medium} medium, ${last.counts.low} low findings.
      <a href="/api/admin/evals/${encodeURIComponent(last.id)}.md" target="_blank" rel="noopener">Findings (Markdown)</a></p>
      <ul class="small">${last.checks.map((c) => `<li>${esc(e.checks.find((k) => k.key === c.key)?.label || c.key)}: <strong>${esc(EV_STATUS[c.status] || c.status)}</strong>. ${esc(c.summary || "")}</li>`).join("")}</ul>` : `<p class="muted small">Not run yet.</p>`}`;
  box.querySelector("[data-evals-run]")?.addEventListener("click", async (ev) => {
    ev.currentTarget.disabled = true;
    try { await api("/api/admin/evals/run", { method: "POST", body: "{}" }); toast("Live checks started.", { type: "success" }); }
    catch (err) { toast(err.message, { type: "error" }); }
    loadEvals(container);
  });
  if (e.running) setTimeout(() => { if (box.isConnected) loadEvals(container); }, 10000);
}

async function load(container) {
  let s;
  try { s = await api("/api/admin/data-health"); }
  catch (err) { container.querySelector(".page-pad").innerHTML = errorState({ title: "Couldn't load data health.", detail: err.message }); return; }
  render(container, s);
}

export async function mount(container) {
  if (!currentMember()?.isAdmin) {
    container.innerHTML = pageHead("Data health") + `<div class="toolbar">${lockedHint("Only admins can see data health.", "member")}</div>`;
    return;
  }
  const { ensureCss } = await import("./agents/cssLoader.js");
  ensureCss("/css/trace.css");
  container.innerHTML = pageHead("Data health", "The public sources the app collects on a schedule, when each last worked, and how much it has stored.", `<a class="btn btn-ghost btn-sm" href="#/name-matches">Name matches</a> <a class="btn btn-ghost btn-sm" href="/api/admin/diagnostics" download>Download diagnostics</a>`)
    + `<div class="page-pad trace-page">${skeleton("rows", { rows: 4 })}</div>`;
  await load(container);
}
