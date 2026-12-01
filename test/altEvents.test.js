// Events timeline (rebuild plan step 2.1): storage, paging and the SEC filings collector.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pif-altev-")), "a.db");
process.env.COLLECTORS = "off";
const altEvents = require("../lib/altEvents");
const secFilings = require("../lib/collectors/secFilings");

test("put upserts by source id and skips rows without a filed date or a known kind", async () => {
  const n = await altEvents.put([
    { source: "t", source_id: "1", ticker: "abc", kind: "deal", title: "Bought X", filed_date: "2026-05-02", event_date: "2026-04-28", amount: 5 },
    { source: "t", source_id: "2", ticker: "ABC", kind: "nope", filed_date: "2026-05-02" },
    { source: "t", source_id: "3", ticker: "ABC", kind: "deal" },
  ]);
  assert.equal(n, 1);
  await altEvents.put([{ source: "t", source_id: "1", ticker: "ABC", kind: "deal", title: "Bought X (amended)", filed_date: "2026-05-02" }]);
  const rows = await altEvents.list({ ticker: "ABC" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, "Bought X (amended)");
  assert.equal(rows[0].license, "redistributable");
  assert.ok(rows[0].as_of);
});

test("list pages by (filed date, id) without dropping same-day rows, and filters kinds", async () => {
  const evs = [];
  for (let i = 0; i < 5; i++) evs.push({ source: "p", source_id: `d${i}`, ticker: "PG", kind: i % 2 ? "earnings" : "report", filed_date: "2026-06-01" });
  evs.push({ source: "p", source_id: "old", ticker: "PG", kind: "report", filed_date: "2026-01-01" });
  await altEvents.put(evs);
  const p1 = await altEvents.list({ ticker: "PG", limit: 3 });
  const last = p1.at(-1);
  const p2 = await altEvents.list({ ticker: "PG", limit: 10, before: last.filed_date, beforeId: last.id });
  assert.equal(p1.length + p2.length, 6);
  assert.equal(new Set([...p1, ...p2].map((e) => e.id)).size, 6);
  assert.equal((await altEvents.list({ ticker: "PG", kinds: ["earnings"] })).length, 2);
  assert.deepStrictEqual(await altEvents.counts("PG"), { earnings: { n: 2, latest: "2026-06-01" }, report: { n: 4, latest: "2026-06-01" } });
});

test("sec filings: 8-K items become kinds; uninteresting forms are dropped", () => {
  const e = secFilings.toEvent("XYZ", { form: "8-K", items: "5.02,9.01", accession: "0001-26-1", filingDate: "2026-03-02", reportDate: "2026-02-27", url: "https://www.sec.gov/x" });
  assert.equal(e.kind, "leadership");
  assert.match(e.title, /Director or officer change/);
  assert.equal(e.event_date, "2026-03-02");
  assert.equal(secFilings.toEvent("XYZ", { form: "8-K", items: "2.02,9.01", accession: "a", filingDate: "2026-03-02" }).kind, "earnings");
  assert.equal(secFilings.toEvent("XYZ", { form: "10-Q", accession: "b", filingDate: "2026-05-01", reportDate: "2026-03-31" }).event_date, "2026-03-31");
  assert.equal(secFilings.toEvent("XYZ", { form: "SC 13D/A", accession: "c", filingDate: "2026-05-01" }).kind, "stake");
  assert.equal(secFilings.toEvent("XYZ", { form: "4", accession: "d", filingDate: "2026-05-01" }), null);
});

test("sec filings collector stores recent filings and ignores old ones", async () => {
  const filings = [
    { form: "10-K", accession: "k1", filingDate: "2026-02-20", reportDate: "2025-12-31", url: "https://www.sec.gov/k" },
    { form: "8-K", items: "1.01", accession: "e1", filingDate: "2026-04-01", url: "https://www.sec.gov/e" },
    { form: "10-K", accession: "k0", filingDate: "2020-02-20" },
    { form: "4", accession: "f4", filingDate: "2026-04-02" },
  ];
  const r = await secFilings.collect({ symbols: ["QQQ", "ZZZ"], now: new Date("2026-06-01T00:00:00Z"), getFilings: async (s) => (s === "QQQ" ? [] : filings) });
  assert.equal(r.rows, 2);
  assert.match(r.message, /1 of 2 symbols/);
  const rows = await altEvents.list({ ticker: "ZZZ" });
  assert.deepStrictEqual(rows.map((e) => e.kind), ["deal", "report"]);
});

test("get_events agent tool returns the timeline", async () => {
  const { TOOLS } = require("../lib/agents/tools");
  const r = await TOOLS.get_events.run({ symbol: "zzz", kinds: [], limit: 5 });
  assert.equal(r.data.length, 2);
  assert.ok(r.data[0].filed_date);
});
