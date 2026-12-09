require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const off = require("../lib/offsiteBackup");

const env = { OFFSITE_BACKUP_ENDPOINT: "https://acct.r2.cloudflarestorage.com", OFFSITE_BACKUP_BUCKET: "pif", OFFSITE_BACKUP_ACCESS_KEY_ID: "AKID", OFFSITE_BACKUP_SECRET_ACCESS_KEY: "SECRET", OFFSITE_BACKUP_KEEP: "2" };

test("SigV4: matches the AWS documented GET Object example", () => {
  const r = off.signV4({
    method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"), headers: { range: "bytes=0-9" },
    payloadHash: off.EMPTY_SHA256, accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1", amzDate: "20130524T000000Z",
  });
  assert.strictEqual(r.signature, "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
  assert.strictEqual(r.canonicalRequest.split("\n").slice(0, 2).join("|"), "GET|/test.txt");
  assert.match(r.headers.authorization, /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20130524\/us-east-1\/s3\/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8/);
});

test("offsite backup: no-op without the four env vars", async () => {
  assert.strictEqual(off.config({}), null);
  assert.strictEqual(off.config({ ...env, OFFSITE_BACKUP_SECRET_ACCESS_KEY: "" }), null);
  let calls = 0;
  const r = await off.uploadBackups(["/nonexistent"], { env: {}, fetchImpl: async () => { calls++; return { ok: true }; } });
  assert.strictEqual(r.skipped, true);
  assert.strictEqual(calls, 0);
});

test("offsite backup: PUT with a signed request, prune keeps the newest days", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pif-offsite-"));
  const file = path.join(dir, "auto-pif-x.db");
  fs.writeFileSync(file, "hello");
  const seen = [];
  const bucketKeys = ["pif/2026-12-07/a.db", "pif/2026-12-08/a.db", "pif/2026-12-09/a.db"];
  const fetchImpl = async (url, init) => {
    seen.push({ url: url.toString(), method: init.method, headers: init.headers });
    if (init.method === "GET") return { ok: true, status: 200, text: async () => `<ListBucketResult><IsTruncated>false</IsTruncated>${bucketKeys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join("")}</ListBucketResult>` };
    return { ok: true, status: 200, text: async () => "" };
  };
  const now = new Date("2026-12-09T03:00:00Z");
  const r = await off.uploadBackups([file], { day: "2026-12-09", env, fetchImpl, now });
  assert.deepStrictEqual([r.uploaded, r.failed, r.pruned], [1, 0, 1]);
  const put = seen[0];
  assert.strictEqual(put.method, "PUT");
  assert.strictEqual(put.url, "https://acct.r2.cloudflarestorage.com/pif/pif/2026-12-09/auto-pif-x.db"); // bucket, then key pif/<day>/<file>
  assert.match(put.headers.authorization, /^AWS4-HMAC-SHA256 Credential=AKID\/20261209\/auto\/s3\/aws4_request/);
  assert.strictEqual(put.headers["x-amz-date"], "20261209T030000Z");
  assert.strictEqual(put.headers["x-amz-content-sha256"], require("node:crypto").createHash("sha256").update("hello").digest("hex"));
  const del = seen.filter((s) => s.method === "DELETE");
  assert.deepStrictEqual(del.map((d) => d.url), ["https://acct.r2.cloudflarestorage.com/pif/pif/2026-12-07/a.db"]);
});

test("offsite backup: a failed upload is logged and reported, never thrown", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pif-offsite-"));
  const file = path.join(dir, "x.db");
  fs.writeFileSync(file, "x");
  const fetchImpl = async () => ({ ok: false, status: 403, text: async () => "AccessDenied" });
  const origErr = console.error; console.error = () => {};
  try {
    const r = await off.uploadBackups([file], { day: "2026-12-09", env, fetchImpl });
    assert.deepStrictEqual([r.uploaded, r.failed], [0, 1]);
  } finally { console.error = origErr; }
});
