// Browser smoke test (npm run test:smoke, not part of `npm test`): boots the real server on a
// throwaway database, signs in as the first admin, visits the main routes at phone and desktop
// width, and fails on any uncaught page error or console error. Failed requests to outside
// hosts (quotes, fonts, the chart CDN fallback) are ignored: the sandbox and CI have no network.
const { startServer, PASSWORD, ADMIN_PASSWORD } = require("./helpers");

function loadPlaywright() {
  try { return require("playwright"); } catch { /* fall through to a global install */ }
  const { execSync } = require("node:child_process");
  const root = execSync("npm root -g", { encoding: "utf8" }).trim();
  return require(require("node:path").join(root, "playwright"));
}

const ROUTES = ["", "today", "briefing", "cockpit", "performance", "risk", "allocation", "rebalance", "rebalance/calendar", "rebalance/whatif", "rebalance/liquidity", "reports", "pitches", "meetings", "pipeline", "coverage", "journal", "convergence", "thesis-drift", "fama-french", "agent-memory", "data-trust", "alerts", "screen", "screen-watch", "screen-watch/alerts", "screen-watch/heatmap", "screen-watch/backtest", "screener", "research", "research/AAPL", "compare", "notes", "market", "insiders", "13f", "macro", "calendar", "earnings-week", "review-queue", "paper", "settings", "no-such-page"];
const SIZES = [[390, 844], [1280, 800]];

(async () => {
  const { chromium } = loadPlaywright();
  const srv = await startServer();
  const failures = [];
  let browser;
  try {
    const setup = await fetch(`${srv.base}/api/auth/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-pif-app": "1" },
      body: JSON.stringify({ setupPassword: PASSWORD, name: "Smoke Admin", email: "smoke@test.edu", password: ADMIN_PASSWORD }),
    });
    if (setup.status !== 201) throw new Error(`setup failed: ${setup.status}`);
    const cookie = /pif_session=([^;]*)/.exec(setup.headers.get("set-cookie"))[1];

    browser = await chromium.launch();
    for (const [width, height] of SIZES) {
      const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
      await ctx.addCookies([{ name: "pif_session", value: cookie, url: srv.base }]);
      const page = await ctx.newPage();
      let where = "";
      const own = (u) => u.startsWith(srv.base);
      page.on("pageerror", (e) => failures.push(`${width}px ${where}: pageerror ${e.message}`));
      page.on("console", (m) => {
        if (m.type() !== "error") return;
        const loc = m.location()?.url || "";
        // "Failed to load resource" lines are network failures (quotes 502, offline hosts), not script errors.
        if (/Failed to load resource|net::ERR/.test(m.text())) return;
        if (loc && !own(loc)) return;
        failures.push(`${width}px ${where}: console ${m.text()}`);
      });
      for (const r of ROUTES) {
        where = `#/${r}`;
        await page.goto(`${srv.base}/#/${r}`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector("#view .view-root", { timeout: 15000 });
        await page.waitForTimeout(1200);
        const h1s = await page.locator("#view h1, #view [aria-level='1']").count();
        const broken = await page.locator("#view").getByText("Something went wrong").count();
        if (broken) failures.push(`${width}px ${where}: view failed to load ("Something went wrong")`);
        if (h1s !== 1) failures.push(`${width}px ${where}: expected one h1, found ${h1s}`);
      }
      await ctx.close();
    }
  } finally {
    await browser?.close();
    await srv.stop();
  }
  if (failures.length) {
    console.error(`Smoke test failed (${failures.length}):\n- ${failures.join("\n- ")}`);
    process.exit(1);
  }
  console.log(`Smoke test passed: ${ROUTES.length} routes x ${SIZES.length} sizes.`);
})().catch((e) => { console.error(e); process.exit(1); });
