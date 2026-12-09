// Content-hashed static assets (PERF-4). index.html is served with ?v=<build hash> on its classic <script> and local
// stylesheet URLs, and any static request that carries ?v= gets a 7-day immutable cache. Everything else (index.html
// itself, the service worker, ES modules that import each other without a version) keeps max-age 0 and revalidates,
// because versioning only some modules would load a module twice under two URLs. The hash is the service worker's
// content hash of public/, so every deploy that changes a file changes every versioned URL.
const fs = require("node:fs");
const path = require("node:path");

function versionHtml(html, version) {
  const add = (u) => (/^(https?:)?\/\//.test(u) || u.startsWith("data:") || u.includes("?") || /\.(webmanifest|png|svg|ico)$/.test(u) ? u : `${u}?v=${version}`);
  return html
    .replace(/(<script\s+src=")([^"]+)(")/g, (m, a, u, c) => a + add(u) + c)
    .replace(/(<link\s+rel="stylesheet"\s+href=")([^"]+)(")/g, (m, a, u, c) => a + add(u) + c);
}

function setHeaders(res, filePath) {
  const q = res.req?.query;
  if (q && q.v && !/(^|[\\/])(sw\.js|index\.html)$/.test(filePath)) res.setHeader("Cache-Control", "public, max-age=604800, immutable");
}

// Registers "/" and "/index.html" (versioned HTML, revalidated on every load).
function mountIndex(app, publicDir, version) {
  const html = versionHtml(fs.readFileSync(path.join(publicDir, "index.html"), "utf8"), version);
  const send = (req, res) => { res.set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=0, must-revalidate" }); res.send(html); };
  app.get(["/", "/index.html"], send);
}

module.exports = { versionHtml, setHeaders, mountIndex };
