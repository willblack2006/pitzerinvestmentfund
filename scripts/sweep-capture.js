// Persona sweep, step 1 (free, no model): boots the real server on a throwaway database (never data/pif.db), walks each
// persona's routes in Chromium at that persona's viewport, sign-in state and colour scheme, and writes a compact digest
// per persona to .sweep/digests/<persona>.md. The persona agents read ONLY that digest, so a sweep costs a few thousand
// tokens per persona instead of a browsing session. Usage: npm run sweep:capture [-- persona-id ...]
// Personas live in eval/personas/<id>.md; their front matter says how to capture them.
const fs = require("node:fs");
const path = require("node:path");
const { startServer } = require("../test/helpers");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, ".sweep", "digests");

function loadPlaywright() {
  try { return require("playwright"); } catch { /* fall through to a global install */ }
  const root = require("node:child_process").execSync("npm root -g", { encoding: "utf8" }).trim();
  return require(path.join(root, "playwright"));
}

// Tiny front-matter reader (key: value, lists as comma-separated). Personas only need flat keys.
function readPersona(file) {
  const src = fs.readFileSync(file, "utf8");
  const m = /^---\n([\s\S]*?)\n---\n/.exec(src);
  if (!m) throw new Error(`${file}: no front matter`);
  const meta = {};
  for (const line of m[1].split("\n")) { const i = line.indexOf(":"); if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  return {
    id: path.basename(file, ".md"),
    width: Number(meta.width || 1280), height: Number(meta.height || 800),
    role: meta.role || "member", // signed-out | member | admin
    scheme: meta.scheme || "light",
    keyboard: meta.keyboard === "true",
    maxText: Number(meta.maxText || 900),
    routes: (meta.routes || "").split(",").map((s) => s.trim()),
  };
}

// Runs in the page: everything a reviewer needs to judge the view, kept short.
function pageProbe({ maxText }) {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
  const view = document.querySelector("#view") || document.body;
  let text = (view.innerText || "").replace(/\n{2,}/g, "\n").replace(/[ \t]+/g, " ").trim();
  // Start at the page's own h1: the sub-tab strip above it repeats on every portfolio page and eats the budget.
  const h1el = view.querySelector("h1, [aria-level='1']");
  const at = h1el ? text.indexOf(h1el.innerText.trim()) : -1;
  if (at > 0) text = text.slice(at);
  const vw = document.documentElement.clientWidth;
  const overflow = [];
  // Inside a sideways-scrolling strip or table wrapper is fine: that is the intended phone pattern.
  const inScroller = (el) => { for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) { const o = getComputedStyle(n).overflowX; if (o === "auto" || o === "scroll" || o === "hidden" || o === "clip") return true; } return false; };
  if (document.documentElement.scrollWidth > vw + 2) overflow.push(`page scrolls sideways (${document.documentElement.scrollWidth}px > ${vw}px)`);
  for (const el of view.querySelectorAll("*")) {
    if (overflow.length >= 4) break;
    const r = el.getBoundingClientRect();
    if (r.right > vw + 2 && vis(el) && !inScroller(el))
      overflow.push(`${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.split(" ")[0] : ""} ends at ${Math.round(r.right)}px`);
  }
  const controls = [...view.querySelectorAll("button, a[href], [role=button], input, select, textarea")].filter(vis);
  const bad = [...new Set((text.match(/[^\n]{0,30}\b(?:NaN|undefined|null|Infinity|\[object Object\]|Invalid Date)\b[^\n]{0,20}/g) || []))].slice(0, 5);
  const h1 = [...view.querySelectorAll("h1, [aria-level='1']")].map((e) => e.innerText.trim()).join(" | ");
  const spinners = [...view.querySelectorAll("[aria-busy=true], .spinner, .loading, .skeleton")].filter(vis).length;
  return { h1, chars: text.length, text: text.slice(0, maxText), overflow, controls: controls.length, bad, spinners };
}

const withTimeout = (pr, ms, fallback) => Promise.race([pr, new Promise((r) => setTimeout(() => r(fallback), ms))]);

// Accessibility via axe-core (Deque, MPL-2.0; a dev dependency): the standard WCAG 2.2 AA rules, scoped to the view so
// the shared shell isn't re-reported on every route. Compact: rule, impact, count, one example target.
const AXE_SRC = (() => { try { return fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8"); } catch { return null; } })();
async function axeScan(page) {
  if (!AXE_SRC) return [];
  return withTimeout((async () => {
    if (!(await page.evaluate(() => Boolean(window.axe)))) await page.evaluate(AXE_SRC); // evaluate, not a <script> tag: the app's CSP blocks inline scripts
    return page.evaluate(async () => {
      const r = await window.axe.run(document.querySelector("#view") || document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] }, resultTypes: ["violations"] });
      const rank = { critical: 0, serious: 1, moderate: 2, minor: 3 };
      return r.violations.sort((a, b) => rank[a.impact] - rank[b.impact]).slice(0, 5)
        .map((v) => ({ id: v.id, impact: v.impact, help: v.help, count: v.nodes.length, example: String(v.nodes[0]?.target?.[0] || "").slice(0, 80) }));
    });
  })(), 15000, []).catch((e) => [{ id: "axe-failed", impact: "minor", help: e.message.slice(0, 80), count: 0, example: "" }]);
}

async function keyboardWalk(page, steps = 14) {
  const out = [];
  await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, 0); });
  for (let i = 0; i < steps; i++) {
    await page.keyboard.press("Tab");
    out.push(await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return "(body)";
      const s = getComputedStyle(el);
      const ring = (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) || (s.boxShadow && s.boxShadow !== "none");
      const label = (el.getAttribute("aria-label") || el.labels?.[0]?.innerText || el.innerText || el.placeholder || el.title || "").trim().replace(/\s+/g, " ").slice(0, 40);
      return `${el.tagName.toLowerCase()} "${label || "NO NAME"}"${ring ? "" : " NO VISIBLE FOCUS"}`;
    }));
  }
  return out;
}

async function capture(browser, srv, p, cookies) {
  const ctx = await browser.newContext({ viewport: { width: p.width, height: p.height }, deviceScaleFactor: 1, colorScheme: p.scheme === "dark" ? "dark" : "light" });
  if (cookies[p.role]) await ctx.addCookies([{ name: "pif_session", value: cookies[p.role], url: srv.base }]);
  const page = await ctx.newPage();
  const lines = [`# Digest: ${p.id}`, "", `Viewport ${p.width}x${p.height}, ${p.scheme}, ${p.role === "signed-out" ? "signed out" : `signed in as ${p.role}`}. Throwaway database with the seed holdings; outside data sources are offline here, so "no data" for quotes, news and filings is expected and is NOT a finding.`, ""];
  let where = "";
  let errs = [], apiOk = [];
  page.on("pageerror", (e) => errs.push(`pageerror: ${e.message.slice(0, 160)}`));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|net::ERR/.test(m.text()) && (m.location()?.url || srv.base).startsWith(srv.base)) errs.push(`console: ${m.text().slice(0, 160)}`); });
  page.on("response", (r) => { const u = r.url(); if (p.role === "signed-out" && u.startsWith(`${srv.base}/api/`) && r.status() === 200 && !/\/api\/auth\//.test(u)) apiOk.push(u.slice(srv.base.length)); });
  for (const r of p.routes) {
    where = `#/${r}`; errs = []; apiOk = [];
    const t0 = Date.now();
    await page.goto(`${srv.base}/#/${r}`, { waitUntil: "domcontentloaded", timeout: 20000 }).catch((e) => errs.push(`navigation: ${e.message.slice(0, 80)}`));
    await page.waitForSelector("#view .view-root, h1, [aria-level='1']", { timeout: 15000, state: "attached" }).catch(() => errs.push("view never rendered within 15 s"));
    await page.waitForTimeout(1200);
    // Give slow panels (offline quote lookups time out) up to 8 s more before judging them stuck.
    await page.waitForFunction(() => !document.querySelector("#view [aria-busy=true], #view .spinner, #view .loading, #view .skeleton") && !/Loading [a-z]+…?$/m.test(document.querySelector("#view")?.innerText || ""), null, { timeout: 8000 }).catch(() => {});
    const ms = Date.now() - t0;
    const d = await withTimeout(page.evaluate(pageProbe, { maxText: p.maxText }), 10000, { h1: "", text: "(probe timed out)", overflow: [], controls: 0, bad: [], spinners: 0 });
    lines.push(`## ${where}  (h1: ${d.h1 || "NONE"}; ready ~${ms} ms; ${d.controls} controls)`);
    const flags = [];
    if (errs.length) flags.push(`errors: ${errs.slice(0, 3).join(" / ")}`);
    if (d.bad.length) flags.push(`suspicious values: ${d.bad.map((s) => JSON.stringify(s.trim())).join(", ")}`);
    if (d.overflow.length) flags.push(`overflow: ${d.overflow.join("; ")}`);
    for (const v of await axeScan(page)) flags.push(`a11y (axe ${v.impact}) ${v.id}: ${v.help} x${v.count}, e.g. ${v.example}`);
    if (d.spinners) flags.push(`${d.spinners} loading indicators still showing after ~9 s`);
    if (apiOk.length) flags.push(`SIGNED-OUT 200 from: ${[...new Set(apiOk)].slice(0, 6).join(", ")}`);
    if (flags.length) lines.push(...flags.map((f) => `- ${f}`));
    if (p.keyboard) lines.push(`- tab order: ${(await withTimeout(keyboardWalk(page), 15000, ["(timed out)"])).join(" > ")}`);
    lines.push("", "```", d.text || "(no text)", "```", "");
  }
  await ctx.close();
  return lines.join("\n");
}

(async () => {
  const only = process.argv.slice(2);
  const files = fs.readdirSync(path.join(ROOT, "eval", "personas")).filter((f) => f.endsWith(".md") && f !== "README.md");
  const personas = files.map((f) => readPersona(path.join(ROOT, "eval", "personas", f))).filter((p) => !only.length || only.includes(p.id));
  fs.mkdirSync(OUT, { recursive: true });
  const { chromium } = loadPlaywright();
  const srv = await startServer();
  let browser;
  try {
    const adminCookie = await srv.ensureAdmin();
    const member = await srv.createMember("Sweeper");
    const cookies = { admin: adminCookie.replace("pif_session=", ""), member: member.cookie.replace("pif_session=", "") };
    browser = await chromium.launch();
    for (const p of personas) {
      const md = await capture(browser, srv, p, cookies);
      fs.writeFileSync(path.join(OUT, `${p.id}.md`), md);
      console.log(`${p.id}: ${p.routes.length} routes, ${Math.round(md.length / 4)} tokens -> .sweep/digests/${p.id}.md`);
    }
  } finally {
    await browser?.close();
    await srv.stop();
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
