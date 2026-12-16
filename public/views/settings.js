import { el, esc, api, can, currentMember, toast, lockedHint, pageHead, confirmAction, benchmarkPresets, benchmarkPicker, readBenchmark, skeleton, errorState, bindRetry } from "../shared.js";

import { ROLE_PRESETS, presetFor, presetFlags, parseInviteList } from "../ui/rolePresets.js";
import { toCsv, download } from "../ui/table.js";
import { TYPICAL_STUDENT_FUND_IPS } from "../ui/ipsPreset.js";
export const title = "Settings";

const POLICY = [
  ["maxPositionPct", "Max single position (% of fund)", "Most student-fund IPSs cap a single name at 5 to 10%."],
  ["maxSectorPct", "Max sector weight (% of fund)", "Limits concentration in one sector; 25 to 35% is common."],
  ["minPositions", "Minimum number of holdings", "Diversification floor."],
  ["maxPositions", "Maximum number of holdings", "Keeps coverage manageable for the analyst team."],
  ["minCashPct", "Minimum cash (% of fund)", "Liquidity buffer for new ideas or withdrawals."],
];

const ACTION_LABEL = {
  "member.join": "Joined with the sign-up link", "joinLink.create": "Made a new sign-up link", "joinLink.revoke": "Turned off the sign-up link", "member.delete": "Deleted an account",
  "position.add": "Added a holding", "position.edit": "Edited a holding", "position.delete": "Removed a holding",
  "transaction.buy": "Bought", "transaction.sell": "Sold", "transaction.dividend": "Recorded a dividend", "transaction.deposit": "Recorded a deposit",
  "transaction.withdrawal": "Recorded a withdrawal", "transaction.fee": "Recorded a fee", "transaction.delete": "Deleted a transaction",
  "dividend.received": "Confirmed a dividend", "dividend.notOwed": "Marked a dividend not owed", "dividend.owedAgain": "Re-opened a dividend",
  "settings.update": "Changed settings", "member.add": "Added a member", "member.update": "Updated a member", "member.invite": "Made a sign-in link",
};
export function activityText(a) {
  const d = a.detail || {};
  const what = [d.symbol, d.shares != null ? `${Number(d.shares).toLocaleString("en-US", { maximumFractionDigits: 4 })} sh` : "", d.name].filter(Boolean).join(" · ");
  return `${ACTION_LABEL[a.action] || a.action}${what ? `: ${what}` : ""}`;
}

const roleOf = (m) => presetFor({ isAdmin: m.isAdmin, canTrade: m.canTrade, canUseAi: m.aiGranted });
// SET4: the object an activity row changed, as an in-app link (or null).
export function activityLink(a) {
  const d = a.detail || {};
  if (a.action.startsWith("member.") && d.id) return `#/members/${encodeURIComponent(d.id)}`;
  if (d.symbol && /^(position|transaction|dividend)\./.test(a.action)) return `#/research/${encodeURIComponent(d.symbol)}`;
  if (a.action.startsWith("settings.")) return "#/settings";
  if (a.action.startsWith("transaction.")) return "#/transactions";
  return null;
}
const activityRow = (a) => { const link = activityLink(a); const text = esc(activityText(a)); return `<li data-act-row><span class="muted small">${esc(a.at.slice(0, 16).replace("T", " "))}</span> <strong>${esc(a.memberName || "System")}</strong> ${link ? `<a href="${link}">${text}</a>` : text}</li>`; };

// Read-only label and value pair, shown instead of a disabled input.
const kvRow = (label, value) => `<div class="kv-row"><dt>${esc(label)}</dt><dd>${value == null || value === "" ? `<span class="muted">Not set</span>` : esc(value)}</dd></div>`;

const joinUrl = (token) => `${location.origin}${location.pathname}#/join/${token}`;
const day = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

// The club's shared sign-up link: post it in the group chat; anyone with it joins as an Analyst.
function joinLinkHtml(link, token) {
  const days = `<label class="field-inline">Works for <select id="joinDays"><option value="7">7 days</option><option value="30" selected>30 days</option><option value="90">90 days</option></select></label>`;
  const cap = `<label class="field-inline">Up to <input type="number" id="joinMax" min="0" max="1000" value="30" style="width:5rem" aria-label="Most people who can join with this link (0 for no limit)" /> people (0 = no limit)</label>`;
  const left = link ? ` ${link.maxUses ? `${link.uses} of ${link.maxUses} places used.` : `${link.uses} joined so far.`}` : "";
  return `<div class="join-link">
    <p class="pf-sub">Sign-up link for the club</p>
    ${link ? `<p class="small">Post the link in the group chat. Anyone who opens it can make an account and starts as an <strong>Analyst</strong>; give out other roles below. Works until ${esc(day(link.expiresAt))}.${left}</p>
      ${token ? `<div class="invite-row"><input type="text" readonly value="${esc(joinUrl(token))}" aria-label="Club sign-up link" /><button type="button" class="btn btn-primary btn-sm" data-copy="${esc(joinUrl(token))}">Copy link</button></div>
      <p class="small">Copy it now. For security it is only shown once.</p>`
      : `<p class="muted small">The link itself isn't shown again. Make a new link if you need to copy it.</p>`}
      <div class="inline-form join-actions">${days}${cap}<button type="button" class="btn btn-ghost btn-sm" id="joinNew">Make a new link</button><button type="button" class="btn btn-danger btn-sm" id="joinOff">Turn off</button></div>
      <p class="muted small">Anyone who gets the link can join, so turn it off (or make a new one) once everyone's in. A new link stops the old one working.</p>`
    : `<p class="small">Make one link to post in the group chat. Anyone who opens it can create their own account as an Analyst, so you don't have to add people one by one.</p>
      <div class="inline-form join-actions">${days}${cap}<button type="button" class="btn btn-primary btn-sm" id="joinNew">Make a sign-up link</button></div>`}
  </div>`;
}

const inviteUrl = (token) => `${location.origin}${location.pathname}#/welcome/${token}`;

// Shown after adding a member or making a new link: the admin copies it and sends it to them.
function inviteBox(name, token) {
  const url = inviteUrl(token);
  return `<div class="invite-box" role="status">
    <p><strong>Sign-in link for ${esc(name)}</strong> (works once, for 7 days). Send it to them by text or email:</p>
    <div class="invite-row"><input type="text" readonly value="${esc(url)}" aria-label="Sign-in link for ${esc(name)}" /><button type="button" class="btn btn-primary btn-sm" data-copy="${esc(url)}">Copy link</button></div>
  </div>`;
}

export async function mount(container) {
  container.innerHTML = skeleton("text", { rows: 5, label: "Loading settings" });
  const admin = can("admin"), trader = can("trade"), member = can("member");
  let s, members, presets, managers, activity;
  try {
    [s, members, presets, managers, activity] = await Promise.all([
      api("/api/settings"), member ? api("/api/members") : Promise.resolve([]), benchmarkPresets(), api("/api/13f/managers"),
      admin ? api("/api/activity?limit=200") : Promise.resolve([]),
    ]);
  } catch (err) {
    container.innerHTML = pageHead("Settings") + errorState({ title: "Couldn't load settings.", detail: err.message, retryId: "page" });
    bindRetry(container, "page", () => mount(container));
    return;
  }

  container.innerHTML = `
    ${pageHead("Settings", "The fund's investment policy, voting rules, cash and members. Admins change policy and members; portfolio managers maintain cash.")}
    ${member ? "" : `<div class="toolbar">${lockedHint("Sign in to manage settings and members.")}</div>`}
    <div class="tab-grid settings-grid">
      <section class="panel" aria-labelledby="ips-h">
        <h3 id="ips-h">Investment policy limits</h3>
        ${admin ? `<form id="policyForm" class="stack-form">
          ${POLICY.map(([k, label, hint]) => `<label>${label}<input name="${k}" type="number" step="any" min="0" value="${s[k] ?? ""}" placeholder="Not set" inputmode="decimal" /><span class="field-hint">${hint} Leave blank for no limit.</span></label>`).join("")}
          <div class="inline-form"><button class="btn btn-primary">Save limits</button><button type="button" class="btn btn-ghost" id="ipsPreset">Use a typical student-fund policy</button></div>
          <p class="muted small">The button fills the boxes with a 10% cap on one position, 30% on one sector, 2% minimum cash and 20 to 45 holdings. Edit them if you like, then press Save limits.</p>
        </form>` : `<dl class="kv-list">${POLICY.map(([k, label]) => kvRow(label, s[k] == null ? null : Number(s[k]).toLocaleString("en-US", { maximumFractionDigits: 2 }))).join("")}</dl>
        ${member ? lockedHint("", "admin") : ""}`}
        <p class="muted small">Breaches show on <a href="#/allocation">Allocation &amp; policy</a> and in <a href="#/alerts">Alerts</a>.</p>
      </section>
      <section class="panel" aria-labelledby="vote-h">
        <h3 id="vote-h">Voting rules &amp; official benchmark</h3>
        ${admin ? `<form id="voteForm" class="stack-form">
          <label>Approval threshold (% yes of yes+no votes)<input name="voteThresholdPct" type="number" min="0" max="100" step="1" value="${s.voteThresholdPct}" /><span class="field-hint">50 = simple majority; 66.7 = two-thirds.</span></label>
          <label>Quorum (minimum votes cast)<input name="voteQuorum" type="number" min="1" step="1" value="${s.voteQuorum}" /></label>
          ${benchmarkPicker("fundBench", s.benchmark, presets, { label: "Fund benchmark" })}
          <span class="field-hint">Currently <strong>${esc(s.benchmarkLabel)}</strong>. The fund's official comparison for reports and the default for visitors. Each member can compare against something else with "Compare with" on Performance, Allocation and Research. Any Yahoo ticker works, or a blend like <code>SPY:60,AGG:40</code>.</span>
          <button class="btn btn-primary">Save</button>
        </form>` : `<dl class="kv-list">
          ${kvRow("Approval threshold", `${s.voteThresholdPct}% yes of yes and no votes`)}
          ${kvRow("Quorum", `${s.voteQuorum} vote${Number(s.voteQuorum) === 1 ? "" : "s"} minimum`)}
          ${kvRow("Fund benchmark", s.benchmarkLabel)}
        </dl>
        <p class="muted small">The fund's official comparison for reports. Each member can compare against something else with "Compare with" on Performance, Allocation and Research.</p>
        ${member ? lockedHint("", "admin") : ""}`}
        ${trader ? `<form id="cashForm" class="stack-form">
          <label>Cash balance ($)<input name="cash" type="number" step="any" min="0" value="${s.cash}" /><span class="field-hint">Normally kept up to date by the Transactions ledger and confirmed dividends.</span></label>
          <button class="btn btn-ghost">Save cash</button>
        </form>` : `<dl class="kv-list">${kvRow("Cash balance", Number(s.cash).toLocaleString("en-US", { style: "currency", currency: "USD" }))}</dl>
        ${member ? lockedHint("", "trade") : ""}`}
      </section>
      <section class="panel span-full" aria-labelledby="mem-h">
        <div class="panel-head"><h3 id="mem-h">Members</h3><span class="muted small">${admin ? "Share the sign-up link, or add people one at a time" : "Club members"}</span></div>
        ${!member ? `<p class="muted">Sign in to see the club's members.</p>` : admin ? `
          <div id="joinLinkBox"></div>
          <p class="pf-sub">Members</p>
          <div id="inviteOut"></div>
          <div class="table-scroll"><table class="mini-table members-table">
            <caption class="sr-only">Fund members and what they can do</caption>
            <thead><tr><th scope="col" class="left">Name</th><th scope="col" class="left">Email</th><th scope="col" class="left">Title</th><th scope="col" class="left">Role</th><th scope="col">Admin</th><th scope="col">Can trade</th><th scope="col">Can use AI</th><th scope="col" class="left">Status</th><th scope="col" class="left">Last seen</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead>
            <tbody>${members.map((m) => `<tr class="${m.active ? "" : "muted"}">
              <th scope="row" class="left"><a href="#/members/${m.id}">${esc(m.name)}</a></th>
              <td class="left small">${esc(m.email || "—")}</td>
              <td class="left"><label class="sr-only" for="title-${m.id}">Title for ${esc(m.name)}</label><input id="title-${m.id}" class="title-input" data-title="${m.id}" value="${esc(m.title || "")}" maxlength="60" /></td>
              <td class="left"><label class="sr-only" for="role-${m.id}">Role for ${esc(m.name)}</label><select id="role-${m.id}" data-role="${m.id}" class="role-tip" title="${esc(ROLE_PRESETS[roleOf(m)]?.can || "A custom mix of the Admin, Can trade and Can use AI boxes.")}">${roleOf(m) ? "" : `<option value="" selected>Custom</option>`}${Object.entries(ROLE_PRESETS).map(([k, p]) => `<option value="${k}" ${roleOf(m) === k ? "selected" : ""}>${p.label}</option>`).join("")}</select></td>
              <td><input type="checkbox" data-flag="isAdmin" data-id="${m.id}" ${m.isAdmin ? "checked" : ""} aria-label="${esc(m.name)} is an admin" /></td>
              <td><input type="checkbox" data-flag="canTrade" data-id="${m.id}" ${m.canTrade ? "checked" : ""} aria-label="${esc(m.name)} can trade" /></td>
              <td><input type="checkbox" data-flag="canUseAi" data-id="${m.id}" ${m.isAdmin || m.aiGranted ? "checked" : ""} ${m.isAdmin ? `disabled title="Admins always have AI access"` : ""} aria-label="${esc(m.name)} can use AI" /></td>
              <td class="left small">${!m.active ? "Alumni" : m.hasPassword ? "Active" : "Invited (no password yet)"}</td>
              <td class="left small">${esc(m.lastSeenAt ? m.lastSeenAt.slice(0, 10) : "—")}</td>
              <td><div class="row-actions">
                ${m.active ? `<button class="btn btn-ghost btn-sm" data-invite="${m.id}" data-name="${esc(m.name)}">${m.hasPassword ? "Password reset link" : "New sign-in link"}</button>` : ""}
                <button class="btn btn-ghost btn-sm" data-active="${m.id}" data-to="${m.active ? 0 : 1}">${m.active ? "Mark alumni" : "Reactivate"}</button>
                ${m.id === currentMember()?.id ? "" : `<button class="btn btn-danger btn-sm" data-delete="${m.id}" data-name="${esc(m.name)}" data-email="${esc(m.email || "")}">Delete</button>`}
              </div></td>
            </tr>`).join("")}</tbody>
          </table></div>
          <form id="addMember" class="inline-form add-member">
            <label>Name <input name="name" required maxlength="80" autocomplete="off" /></label>
            <label>Email <input name="email" type="email" required autocomplete="off" /></label>
            <label>Title <input name="title" maxlength="60" placeholder="Analyst" /></label>
            <label>Role <select name="role" id="addRole"><option value="">Custom (use the boxes)</option>${Object.entries(ROLE_PRESETS).map(([k, p]) => `<option value="${k}">${p.label}</option>`).join("")}</select></label>
            <label class="check"><input type="checkbox" name="canTrade" /> Can trade</label>
            <label class="check"><input type="checkbox" name="canUseAi" /> Can use AI</label>
            <label class="check"><input type="checkbox" name="isAdmin" /> Admin</label>
            <button class="btn btn-primary btn-sm">Add member</button>
          </form>
          <details class="bulk-invite"><summary>Invite several people at once</summary>
            <form id="bulkInvite" class="stack-form">
              <label>Emails (one per line, or "Name &lt;email&gt;", commas ok)<textarea name="list" rows="4" placeholder="ana@school.edu&#10;Bo Chen &lt;bo@school.edu&gt;"></textarea></label>
              <label>Role <select name="role">${Object.entries(ROLE_PRESETS).map(([k, p]) => `<option value="${k}" ${k === "analyst" ? "selected" : ""}>${p.label}</option>`).join("")}</select></label>
              <p class="muted small" id="roleCan">${esc(ROLE_PRESETS.analyst.can)}</p>
              <button class="btn btn-primary btn-sm">Add and make sign-in links</button>
            </form><div id="bulkOut"></div>
          </details>
          <dl class="muted small role-help">${Object.values(ROLE_PRESETS).map((p) => `<dt><strong>${p.label}</strong></dt><dd>${esc(p.can)}</dd>`).join("")}</dl>
          <p class="muted small">"Can trade" lets someone change the real fund: holdings, trades, cash and dividends. "Can use AI" turns on AI briefs, Ask PIF and the research agents for that person; admins always have it, and every use counts toward the AI budget below. Admins manage members and fund policy. Marking someone alumni signs them out everywhere and keeps their votes, notes and messages on record.</p>`
        : `<ul class="member-list">${members.filter((m) => m.active).map((m) => `<li><a href="#/members/${m.id}"><strong>${esc(m.name)}</strong></a> <span class="muted small">${esc(m.title || "")}</span></li>`).join("")}</ul>`}
      </section>
      ${admin ? `<section class="panel span-full" aria-labelledby="act-h">
        <div class="panel-head"><h3 id="act-h">Activity log</h3><span class="muted small">Every change to the fund, members and settings</span></div>
        ${activity.length ? `<div class="toolbar"><label class="field-inline small">Show <select id="actFilter" aria-label="Filter the activity log"><option value="">Everything</option>${[...new Set(activity.map((a) => a.action.split(".")[0]))].sort().map((k) => `<option value="${esc(k)}">${esc(k)}</option>`).join("")}</select></label>
          <label class="field-inline small">Member <input id="actMember" size="12" placeholder="Name" aria-label="Filter by member name" /></label>
          <button type="button" class="btn btn-ghost btn-sm" id="actCsv">Export CSV</button></div>
          <ul class="activity-list" id="actList">${activity.map(activityRow).join("")}</ul>` : `<p class="muted">No activity yet.</p>`}
      </section>` : ""}
      <section class="panel span-full" aria-labelledby="13f-h">
        <div class="panel-head"><h3 id="13f-h">13F tracker: managers followed</h3><a class="small" href="#/13f">Open tracker →</a></div>
        ${managers.length ? `
          <ul class="link-list">${managers.map((m) => `<li>${esc(m.name || m.cik)} <span class="muted small">(CIK ${esc(m.cik)})</span>${member ? ` <button class="btn-link small" data-del-manager="${esc(m.cik)}">Remove</button>` : ""}</li>`).join("")}</ul>`
          : `<p class="muted">No managers followed yet.</p>`}
        ${member ? `
          <form id="findManager" class="inline-form" role="search">
            <label>Find a manager by name <input name="q" required minlength="2" maxlength="80" placeholder="e.g. Bridgewater" autocomplete="off" /></label>
            <button class="btn btn-primary btn-sm">Search EDGAR</button>
          </form>
          <div id="managerResults" aria-live="polite"></div>
          <form id="addManager" class="inline-form">
            <label>Or add by CIK <input name="cik" required placeholder="e.g. 0001067983" maxlength="10" /></label>
            <label>Name <input name="name" placeholder="e.g. Berkshire Hathaway" maxlength="120" /></label>
            <button class="btn btn-ghost btn-sm">Follow</button>
          </form>
          <p class="muted small">Name search covers firms that file 13F-HR reports with the SEC. If it misses one, find the CIK on <a href="https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&type=13F-HR" target="_blank" rel="noopener">SEC EDGAR's 13F filer search<span class="sr-only"> (opens in new tab)</span></a>. Up to 20 managers.</p>` : ""}
      </section>
    </div>`;

  enhanceSettings(container);
  if (admin) wireActivity(container, activity);
  if (!member) return;

  const save = async (body, msg) => {
    try {
      await api("/api/settings", { method: "PUT", body: JSON.stringify(body) });
      toast(msg, { type: "success" });
      mount(container);
    } catch (err) { toast(err.message, { type: "error" }); }
  };
  el("ipsPreset")?.addEventListener("click", () => {
    const form = el("policyForm");
    for (const [k, v] of Object.entries(TYPICAL_STUDENT_FUND_IPS)) if (form.elements[k]) form.elements[k].value = String(v);
    toast("Typical limits filled in. Press Save limits to keep them.");
  });
  el("policyForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const body = {};
    for (const [k, v] of new FormData(e.target).entries()) body[k] = v.trim() === "" ? null : Number(v); // blank = no limit
    save(body, "Policy limits saved.");
  });
  el("voteForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    save({ voteThresholdPct: Number(f.get("voteThresholdPct")), voteQuorum: Number(f.get("voteQuorum")), benchmark: readBenchmark("fundBench") }, "Voting rules and benchmark saved.");
  });
  el("cashForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    save({ cash: Number(new FormData(e.target).get("cash")) }, "Cash saved.");
  });

  container.addEventListener("click", async (e) => {
    const copy = e.target.closest("[data-copy]");
    if (copy) {
      try { await navigator.clipboard.writeText(copy.dataset.copy); toast("Link copied.", { type: "success" }); }
      catch { copy.previousElementSibling?.select(); toast("Press Cmd/Ctrl+C to copy the selected link."); }
    }
  });

  if (admin) wireMembers(container);

  const followed = new Set(managers.map((m) => m.cik));
  el("findManager")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = new FormData(e.target).get("q").trim();
    const box = el("managerResults");
    box.innerHTML = `<p class="muted small">Searching EDGAR…</p>`;
    try {
      const { results } = await api(`/api/13f/search?q=${encodeURIComponent(q)}`);
      box.innerHTML = results.length
        ? `<ul class="link-list">${results.map((m) => `<li>${esc(m.name)} <span class="muted small">(CIK ${esc(m.cik)})</span> ${followed.has(m.cik) ? `<span class="muted small">Following</span>` : `<button type="button" class="btn-link small" data-follow-cik="${esc(m.cik)}" data-follow-name="${esc(m.name)}">Follow</button>`}</li>`).join("")}</ul>`
        : `<p class="muted small">No 13F filer with “${esc(q)}” in its name. Try a shorter or different part of the name.</p>`;
    } catch (err) {
      box.innerHTML = `<p class="muted small">${esc(err.message)}</p>`;
    }
  });
  el("managerResults")?.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-follow-cik]");
    if (!b) return;
    try {
      await api("/api/13f/managers", { method: "POST", body: JSON.stringify({ cik: b.dataset.followCik, name: b.dataset.followName }) });
      toast("Manager added.", { type: "success" });
      mount(container);
    } catch (err) { toast(err.message, { type: "error" }); }
  });
  el("addManager")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    try {
      await api("/api/13f/managers", { method: "POST", body: JSON.stringify(body) });
      toast("Manager added.", { type: "success" });
      mount(container);
    } catch (err) { toast(err.message, { type: "error" }); }
  });
  container.querySelectorAll("[data-del-manager]").forEach((b) => b.addEventListener("click", async () => {
    try {
      await api(`/api/13f/managers/${b.dataset.delManager}`, { method: "DELETE" });
      mount(container);
    } catch (err) { toast(err.message, { type: "error" }); }
  }));
}

// Admin members table: add, toggle access, titles, sign-in links, alumni.
async function wireJoinLink() {
  const box = el("joinLinkBox");
  if (!box) return;
  const draw = (link, token) => {
    box.innerHTML = joinLinkHtml(link, token);
    el("joinNew").addEventListener("click", async () => {
      if (link && !(await confirmAction({ title: "Make a new sign-up link?", body: "The current link stops working. Anyone who already joined keeps their account.", confirmLabel: "Make new link" }))) return;
      try { const made = (await api("/api/auth/join-link", { method: "POST", body: JSON.stringify({ days: Number(el("joinDays").value), maxUses: Number(el("joinMax").value) || 0 }) })).link; draw(made, made.token); toast("New sign-up link ready. Copy it into the group chat.", { type: "success" }); } catch (err) { toast(err.message, { type: "error" }); }
    });
    el("joinOff")?.addEventListener("click", async () => {
      if (!(await confirmAction({ title: "Turn off the sign-up link?", body: "Nobody new can join with it. Existing accounts aren't affected.", confirmLabel: "Turn off", danger: true }))) return;
      try { await api("/api/auth/join-link", { method: "DELETE" }); draw(null); toast("Sign-up link turned off."); } catch (err) { toast(err.message, { type: "error" }); }
    });
  };
  try { draw((await api("/api/auth/join-link")).link); } catch (err) { box.innerHTML = `<p class="muted small">${esc(err.message)}</p>`; }
}

function wireMembers(container) {
  wireJoinLink();
  el("addMember").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const body = { name: f.get("name"), email: f.get("email"), title: f.get("title") || "Analyst", canTrade: f.get("canTrade") === "on", canUseAi: f.get("canUseAi") === "on", isAdmin: f.get("isAdmin") === "on", ...(presetFlags(f.get("role")) || {}) };
    try {
      const r = await api("/api/members", { method: "POST", body: JSON.stringify(body) });
      await mount(container);
      el("inviteOut").innerHTML = inviteBox(r.member.name, r.inviteToken);
      el("inviteOut").querySelector("input").select();
    } catch (err) { toast(err.message, { type: "error" }); }
  });

  el("bulkInvite")?.addEventListener("change", (e) => { if (e.target.name === "role") el("roleCan").textContent = ROLE_PRESETS[e.target.value].can; });
  el("bulkInvite")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(e.target), preset = ROLE_PRESETS[f.get("role")];
    const { people, bad } = parseInviteList(f.get("list"));
    if (!people.length) { toast(bad.length ? `Couldn't read: ${bad.join(", ")}` : "Paste at least one email.", { type: "error" }); return; }
    const made = [], failed = [];
    for (const p of people) {
      try { const r = await api("/api/members", { method: "POST", body: JSON.stringify({ name: p.name, email: p.email, title: preset.title, ...preset.flags }) }); made.push({ name: r.member.name, token: r.inviteToken }); }
      catch (err) { failed.push(`${p.email} (${err.message.replace(/\.$/, "")})`); }
    }
    await mount(container);
    el("inviteOut").innerHTML = made.map((m) => inviteBox(m.name, m.token)).join("") + (failed.length || bad.length ? `<p class="notice small">Skipped: ${esc([...failed, ...bad].join("; "))}</p>` : "");
    toast(`Added ${made.length} of ${people.length + bad.length}.`, { type: failed.length || bad.length ? "info" : "success" });
  });
  const tbody = container.querySelector(".members-table tbody");
  const update = async (id, body, msg) => {
    try { await api(`/api/members/${id}`, { method: "PUT", body: JSON.stringify(body) }); if (msg) toast(msg); return true; }
    catch (err) { toast(err.message, { type: "error" }); mount(container); return false; }
  };
  tbody.addEventListener("change", async (e) => {
    const t = e.target;
    if (t.dataset.role && presetFlags(t.value)) await update(t.dataset.role, { ...presetFlags(t.value), title: undefined }, "Role updated.").then(() => mount(container));
    if (t.dataset.flag) await update(t.dataset.id, { [t.dataset.flag]: t.checked }, "Access updated.");
    if (t.dataset.title) await update(t.dataset.title, { title: t.value }, "Title updated.");
  });
  tbody.addEventListener("click", async (e) => {
    const inv = e.target.closest("[data-invite]");
    const activeBtn = e.target.closest("[data-active]");
    if (inv) {
      try {
        const r = await api(`/api/members/${inv.dataset.invite}/invite`, { method: "POST" });
        el("inviteOut").innerHTML = inviteBox(inv.dataset.name, r.inviteToken);
        el("inviteOut").scrollIntoView({ block: "nearest" });
        el("inviteOut").querySelector("input").select();
      } catch (err) { toast(err.message, { type: "error" }); }
    }
    const delBtn = e.target.closest("[data-delete]");
    if (delBtn) {
      const who = `${delBtn.dataset.name}${delBtn.dataset.email ? ` (${delBtn.dataset.email})` : ""}`;
      const ok = await confirmAction({ title: `Delete ${who}?`, body: "This permanently removes the account and its notes, chat messages, votes, paper trades, lists and alerts. Pitches they wrote stay. They (or anyone) can then sign up again with that name and email. For someone leaving the club, use Mark alumni instead. This can't be undone.", confirmLabel: "Delete account", danger: true });
      if (!ok) return;
      try {
        await api(`/api/members/${delBtn.dataset.delete}`, { method: "DELETE" });
        toast(`${delBtn.dataset.name}'s account was deleted.`);
        mount(container);
      } catch (err) { toast(err.message, { type: "error" }); }
    }
    if (activeBtn) {
      const to = activeBtn.dataset.to === "1";
      if (!to && !(await confirmAction({ title: "Mark as alumni?", body: "They'll be signed out everywhere and can't sign in again until reactivated. Their votes, notes and messages are kept.", confirmLabel: "Mark alumni" }))) return;
      if (await update(activeBtn.dataset.active, { active: to })) mount(container);
    }
  });
}

// SET4: filter by area or member, and export what is shown.
function wireActivity(container, activity) {
  const list = container.querySelector("#actList");
  if (!list) return;
  const shown = () => {
    const k = container.querySelector("#actFilter").value, m = container.querySelector("#actMember").value.trim().toLowerCase();
    return activity.filter((a) => (!k || a.action.startsWith(`${k}.`)) && (!m || (a.memberName || "system").toLowerCase().includes(m)));
  };
  const draw = () => { const rows = shown(); list.innerHTML = rows.length ? rows.map(activityRow).join("") : `<li class="muted">Nothing matches.</li>`; };
  container.querySelector("#actFilter").addEventListener("change", draw);
  container.querySelector("#actMember").addEventListener("input", draw);
  container.querySelector("#actCsv").addEventListener("click", () => {
    download("pif-activity.csv", toCsv([["When", "Member", "Action", "Detail"], ...shown().map((a) => [a.at, a.memberName || "System", a.action, activityText(a)])]));
  });
}

// SET1: a jump list, a search box that hides panels without a match, and a bar that warns about unsaved edits.
function enhanceSettings(container) {
  const grid = container.querySelector(".settings-grid");
  if (!grid) return;
  const panels = [...grid.querySelectorAll("section.panel")];
  const nameOf = (p) => p.querySelector("h3")?.textContent.trim() || "Section";
  panels.forEach((p, i) => { p.id = p.id || `set-${i}`; p.dataset.text = p.textContent.toLowerCase(); });
  const nav = document.createElement("nav");
  nav.className = "settings-nav";
  nav.setAttribute("aria-label", "Settings sections");
  nav.innerHTML = `<label class="sr-only" for="setSearch">Search settings</label><input id="setSearch" type="search" placeholder="Search settings" autocomplete="off" />
    ${panels.map((p) => `<button type="button" class="btn btn-ghost btn-sm" data-jump="${p.id}">${esc(nameOf(p))}</button>`).join("")}<span class="muted small" id="setNone" role="status"></span>`;
  grid.before(nav);
  nav.addEventListener("click", (e) => {
    const b = e.target.closest("[data-jump]");
    if (b) { const p = document.getElementById(b.dataset.jump); p?.scrollIntoView({ behavior: "smooth", block: "start" }); p?.setAttribute("tabindex", "-1"); p?.focus({ preventScroll: true }); }
  });
  nav.querySelector("#setSearch").addEventListener("input", (e) => {
    const q = e.target.value.trim().toLowerCase();
    let n = 0;
    panels.forEach((p) => { const hit = !q || p.dataset.text.includes(q); p.hidden = !hit; if (hit) n++; });
    nav.querySelector("#setNone").textContent = q && !n ? "No settings match." : "";
  });
  // Dirty state: each panel still saves with its own button; the bar lists what is waiting.
  const dirty = new Set();
  const bar = document.createElement("div");
  bar.className = "dirty-bar hidden"; bar.setAttribute("role", "status");
  bar.innerHTML = `<span id="dirtyText"></span><button type="button" class="btn btn-ghost btn-sm" id="dirtyDiscard">Discard changes</button>`;
  grid.after(bar);
  const paint = () => { bar.classList.toggle("hidden", !dirty.size); bar.querySelector("#dirtyText").textContent = `Unsaved changes in ${[...dirty].join(", ")}. Press that section's Save button.`; };
  grid.addEventListener("input", (e) => { const f = e.target.closest("form.stack-form"); if (!f || e.target.closest("[id=bulkInvite]")) return; dirty.add(nameOf(f.closest("section.panel"))); paint(); });
  grid.addEventListener("submit", (e) => { const p = e.target.closest("section.panel"); if (p) { dirty.delete(nameOf(p)); paint(); } });
  bar.querySelector("#dirtyDiscard").addEventListener("click", () => { dirty.clear(); paint(); mount(container); });
  window.addEventListener("beforeunload", (e) => { if (dirty.size && container.isConnected) { e.preventDefault(); e.returnValue = ""; } });
}
