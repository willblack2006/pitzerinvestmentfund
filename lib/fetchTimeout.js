// fetch with a hard timeout and an optional response-size cap, for every non-LLM data source.
// Errors never carry the URL's query string (it can hold tokens, API keys or Yahoo crumbs).
//   const res = await fetchTimeout(url, { headers }, { ms: 15000, maxBytes: 5e6 });
const DEFAULT_MS = () => { const n = parseInt(process.env.FETCH_TIMEOUT_MS, 10); return n > 0 ? n : 15000; };

// "https://host/path?token=abc" -> "https://host/path"; anything unparseable becomes "(url)".
function safeUrl(url) {
  try { const u = new URL(String(url)); return `${u.origin}${u.pathname}`; } catch { return "(url)"; }
}

async function fetchTimeout(url, init = {}, { ms = DEFAULT_MS(), maxBytes = 0, fetchImpl } = {}) {
  const f = fetchImpl || globalThis.fetch;
  const signal = init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
  let res;
  try {
    res = await f(url, { ...init, signal });
  } catch (err) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError") {
      throw Object.assign(new Error(`Request timed out after ${Math.round(ms / 1000)}s: ${safeUrl(url)}`), { code: "ETIMEOUT" });
    }
    throw Object.assign(new Error(`Request failed: ${safeUrl(url)} (${err?.cause?.code || err?.code || "network error"})`), { code: err?.cause?.code || err?.code });
  }
  if (maxBytes > 0) {
    const len = Number(res.headers?.get?.("content-length"));
    if (Number.isFinite(len) && len > maxBytes) {
      try { await res.body?.cancel?.(); } catch { /* ignore */ }
      throw Object.assign(new Error(`Response too large (${len} bytes, limit ${maxBytes}): ${safeUrl(url)}`), { code: "ETOOBIG" });
    }
  }
  return res;
}

module.exports = { fetchTimeout, safeUrl };
