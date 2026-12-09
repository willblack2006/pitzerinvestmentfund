// Off-box copies of the daily backups (lib/backup.js for SQLite, lib/backupPg.js for Postgres). Both write to
// BACKUP_DIR on the same disk as the database, so a lost disk takes the backups with it. This uploads each finished
// backup file to an S3-compatible bucket (Cloudflare R2 in production) with AWS Signature V4, using only Node's
// crypto and fetch (no SDK).
//
// Env (all four required, otherwise nothing happens and one line is logged):
//   OFFSITE_BACKUP_ENDPOINT           https://<account>.r2.cloudflarestorage.com
//   OFFSITE_BACKUP_BUCKET
//   OFFSITE_BACKUP_ACCESS_KEY_ID
//   OFFSITE_BACKUP_SECRET_ACCESS_KEY
// Optional: OFFSITE_BACKUP_KEEP (days of backups kept in the bucket, default 14), OFFSITE_BACKUP_REGION (default "auto").
//
// Keys are pif/<yyyy-mm-dd>/<filename>. Failures are logged and never thrown: a failed upload must not fail the backup.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");

const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const PREFIX = "pif/";
let warnedUnconfigured = false;

function config(env = process.env) {
  const endpoint = env.OFFSITE_BACKUP_ENDPOINT, bucket = env.OFFSITE_BACKUP_BUCKET;
  const accessKeyId = env.OFFSITE_BACKUP_ACCESS_KEY_ID, secretAccessKey = env.OFFSITE_BACKUP_SECRET_ACCESS_KEY;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  const url = new URL(endpoint);
  return {
    url, bucket, accessKeyId, secretAccessKey,
    region: env.OFFSITE_BACKUP_REGION || "auto",
    keep: Math.max(1, parseInt(env.OFFSITE_BACKUP_KEEP, 10) || 14),
  };
}

const sha256Hex = (data) => crypto.createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => crypto.createHmac("sha256", key).update(data, "utf8").digest();
const uriEncode = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
// Path segments are encoded, the slashes between them are not.
const encodePath = (p) => p.split("/").map(uriEncode).join("/");

// AWS Signature V4 for one request. headers: lower-case names -> values (host, x-amz-date and
// x-amz-content-sha256 are added here). Returns the headers to send, including Authorization.
function signV4({ method, url, headers = {}, payloadHash, accessKeyId, secretAccessKey, region, service = "s3", amzDate }) {
  const date = amzDate.slice(0, 8);
  const all = { ...headers, host: url.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
  const names = Object.keys(all).map((k) => k.toLowerCase()).sort();
  const canonicalHeaders = names.map((k) => `${k}:${String(all[k]).trim().replace(/\s+/g, " ")}`);
  const signedHeaders = names.join(";");
  const query = [...url.searchParams.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${uriEncode(k)}=${uriEncode(v)}`).join("&");
  const canonicalRequest = [method, url.pathname, query, ...canonicalHeaders, "", signedHeaders, payloadHash].join("\n");
  const scope = `${date}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const kSigning = hmac(hmac(hmac(hmac("AWS4" + secretAccessKey, date), region), service), "aws4_request");
  const signature = crypto.createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");
  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const out = { ...all, authorization };
  delete out.host; // fetch sets it
  return { headers: out, canonicalRequest, stringToSign, signature };
}

const amzNow = (now = new Date()) => now.toISOString().replace(/[:-]|\.\d{3}/g, "");

// Object URL in path style: <endpoint>/<bucket>/<key>, with the endpoint's own path (if any) kept in front.
function objectUrl(cfg, key) {
  const u = new URL(cfg.url.toString());
  u.pathname = `${u.pathname.replace(/\/$/, "")}/${uriEncode(cfg.bucket)}/${encodePath(key)}`;
  u.search = "";
  return u;
}

async function send(cfg, { method, url, payloadHash = EMPTY_SHA256, body, headers = {}, fetchImpl, now }) {
  const signed = signV4({ method, url, headers: { ...headers }, payloadHash, accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, region: cfg.region, amzDate: amzNow(now) });
  const init = { method, headers: signed.headers };
  if (body !== undefined) init.body = body;
  if (body && typeof body.pipe === "function") { init.body = Readable.toWeb(body); init.duplex = "half"; }
  const res = await fetchImpl(url, init);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${method} ${url.pathname} -> HTTP ${res.status} ${text.slice(0, 200)}`.trim());
  }
  return res;
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    fs.createReadStream(file).on("data", (c) => h.update(c)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
  });
}

// PUT one file. Streams the body; the payload hash is computed in a first pass over the file.
async function putFile(cfg, file, key, { fetchImpl = fetch, now } = {}) {
  const payloadHash = await sha256File(file);
  const size = fs.statSync(file).size;
  await send(cfg, {
    method: "PUT", url: objectUrl(cfg, key), payloadHash, fetchImpl, now,
    headers: { "content-length": String(size), "content-type": "application/octet-stream" },
    body: fs.createReadStream(file),
  });
}

// Lists every key under the prefix (ListObjectsV2, follows continuation tokens).
async function listKeys(cfg, { fetchImpl = fetch, now } = {}) {
  const keys = [];
  let token = null;
  do {
    const url = objectUrl(cfg, "");
    url.searchParams.set("list-type", "2");
    url.searchParams.set("prefix", PREFIX);
    if (token) url.searchParams.set("continuation-token", token);
    const res = await send(cfg, { method: "GET", url, fetchImpl, now });
    const xml = await res.text();
    for (const m of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) keys.push(decodeXml(m[1]));
    const next = xml.match(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/);
    token = /<IsTruncated>true<\/IsTruncated>/.test(xml) && next ? decodeXml(next[1]) : null;
  } while (token);
  return keys;
}

const decodeXml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

// Keeps the newest cfg.keep day folders and deletes every object in older ones. Returns the number deleted.
async function prune(cfg, { fetchImpl = fetch, now } = {}) {
  const keys = await listKeys(cfg, { fetchImpl, now });
  const days = [...new Set(keys.map((k) => k.split("/")[1]).filter(Boolean))].sort().reverse();
  const old = new Set(days.slice(cfg.keep));
  let deleted = 0;
  for (const key of keys) {
    if (!old.has(key.split("/")[1])) continue;
    await send(cfg, { method: "DELETE", url: objectUrl(cfg, key), fetchImpl, now });
    deleted++;
  }
  return deleted;
}

// Uploads finished backup files for one day (a path, or { file, name } to rename the key), then prunes the bucket. Never throws; returns { uploaded, failed, pruned }.
async function uploadBackups(files, { day = new Date().toISOString().slice(0, 10), fetchImpl = fetch, now, env } = {}) {
  const cfg = config(env);
  if (!cfg) {
    if (!warnedUnconfigured) { warnedUnconfigured = true; console.log("[offsiteBackup] off: set OFFSITE_BACKUP_ENDPOINT, _BUCKET, _ACCESS_KEY_ID and _SECRET_ACCESS_KEY to copy backups off the server"); }
    return { uploaded: 0, failed: 0, pruned: 0, skipped: true };
  }
  let uploaded = 0, failed = 0, pruned = 0;
  for (const f of files) {
    const file = typeof f === "string" ? f : f.file;
    const name = typeof f === "string" ? path.basename(f) : f.name;
    try { await putFile(cfg, file, `${PREFIX}${day}/${name}`, { fetchImpl, now }); uploaded++; }
    catch (err) { failed++; console.error(`[offsiteBackup] upload of ${name} failed:`, String(err.message).slice(0, 300)); }
  }
  if (uploaded) {
    try { pruned = await prune(cfg, { fetchImpl, now }); }
    catch (err) { console.error("[offsiteBackup] pruning old copies failed:", String(err.message).slice(0, 300)); }
  }
  if (uploaded || failed) console.log(`[offsiteBackup] ${uploaded} uploaded, ${failed} failed, ${pruned} old object(s) removed`);
  return { uploaded, failed, pruned };
}

module.exports = { config, signV4, uploadBackups, prune, listKeys, putFile, objectUrl, amzNow, EMPTY_SHA256 };
