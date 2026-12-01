// SEC Form 4 insider trades into the events timeline (rebuild plan step 2.3). No network: the
// XML below follows EDGAR's ownershipDocument layout.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pif-form4-")), "f.db");
process.env.COLLECTORS = "off";
const form4 = require("../lib/collectors/form4");
const altEvents = require("../lib/altEvents");

const tx = (code, ad, date, shares, price, after) => `
  <nonDerivativeTransaction>
    <securityTitle><value>Common Stock</value></securityTitle>
    <transactionDate><value>${date}</value></transactionDate>
    <transactionCoding><transactionFormType>4</transactionFormType><transactionCode>${code}</transactionCode><equitySwapInvolved>0</equitySwapInvolved></transactionCoding>
    <transactionAmounts>
      <transactionShares><value>${shares}</value></transactionShares>
      <transactionPricePerShare>${price == null ? "" : `<value>${price}</value>`}</transactionPricePerShare>
      <transactionAcquiredDisposedCode><value>${ad}</value></transactionAcquiredDisposedCode>
    </transactionAmounts>
    <postTransactionAmounts><sharesOwnedFollowingTransaction><value>${after}</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
    <ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature>
  </nonDerivativeTransaction>`;
const doc = (trades, { tenb51 = false } = {}) => `<?xml version="1.0"?>
<ownershipDocument>
  <documentType>4</documentType>
  ${tenb51 ? "<aff10b5One>1</aff10b5One>" : ""}
  <issuer><issuerCik>0000000001</issuerCik><issuerName>Acme Corp</issuerName><issuerTradingSymbol>acme</issuerTradingSymbol></issuer>
  <reportingOwner>
    <reportingOwnerId><rptOwnerCik>0000000009</rptOwnerCik><rptOwnerName>Doe Jane &amp; Co</rptOwnerName></reportingOwnerId>
    <reportingOwnerRelationship><isDirector>0</isDirector><isOfficer>1</isOfficer><officerTitle>Chief Financial Officer</officerTitle></reportingOwnerRelationship>
  </reportingOwner>
  <nonDerivativeTable>${trades.join("")}</nonDerivativeTable>
</ownershipDocument>`;

test("parseForm4 reads owner, role and every trade", () => {
  const p = form4.parseForm4(doc([tx("P", "A", "2026-05-01", "1,000", "10.50", 5000), tx("M", "A", "2026-05-01", 200, 0, 5200)]));
  assert.equal(p.issuerTicker, "ACME");
  assert.deepStrictEqual(p.owners, [{ name: "Doe Jane & Co", role: "Chief Financial Officer" }]);
  assert.equal(p.trades.length, 2);
  assert.deepStrictEqual(p.trades[0], { date: "2026-05-01", code: "P", shares: 1000, price: 10.5, direction: "buy", ownedAfter: 5000, direct: true });
  assert.equal(p.plan10b51, false);
});

test("toEvents keeps open-market buys and sells only, one per code and day", () => {
  const parsed = form4.parseForm4(doc([
    tx("S", "D", "2026-05-02", 100, 20, 900), tx("S", "D", "2026-05-02", 50, 22, 850), // two lots, same day
    tx("A", "A", "2026-05-02", 500, 0, 1350), tx("F", "D", "2026-05-02", 40, 21, 1310),
  ], { tenb51: true }));
  const evs = form4.toEvents("ACME", { accession: "0009-26-1", filingDate: "2026-05-04", url: "https://www.sec.gov/x.xml" }, parsed);
  assert.equal(evs.length, 1);
  const e = evs[0];
  assert.equal(e.direction, "sell");
  assert.equal(e.amount, 3100);
  assert.equal(e.payload.shares, 150);
  assert.equal(e.event_date, "2026-05-02"); assert.equal(e.filed_date, "2026-05-04");
  assert.match(e.title, /Doe Jane & Co \(Chief Financial Officer\) sold 150 shares for about \$3,100 \(preset 10b5-1 plan\)/);
});

test("rawXmlUrl drops the styled-view folder", () => {
  assert.equal(form4.rawXmlUrl("https://www.sec.gov/Archives/edgar/data/1/0001/xslF345X05/wk-form4_1.xml"), "https://www.sec.gov/Archives/edgar/data/1/0001/wk-form4_1.xml");
});

test("collect reads each new Form 4 once, newest first, and respects the per-run cap", async () => {
  const filings = [
    { form: "4", accession: "a1", filingDate: "2026-05-04", url: "https://www.sec.gov/A/xslF345X05/a1.xml" },
    { form: "4", accession: "a2", filingDate: "2026-05-10", url: "https://www.sec.gov/A/xslF345X05/a2.xml" },
    { form: "4", accession: "old", filingDate: "2025-01-01", url: "https://www.sec.gov/A/old.xml" },
    { form: "10-Q", accession: "q", filingDate: "2026-05-01", url: "https://www.sec.gov/A/q.htm" },
  ];
  const fetched = [];
  const fetchXml = async (url) => { fetched.push(url); return doc([tx("P", "A", "2026-05-03", 10, 5, 10)]); };
  const now = new Date("2026-06-01T00:00:00Z");
  const r1 = await form4.collect({ symbols: ["ACME"], now, getFilings: async () => filings, fetchXml, maxFetch: 1 });
  assert.deepStrictEqual(fetched, ["https://www.sec.gov/A/a2.xml"]);
  assert.match(r1.message, /1 left for the next run/);
  const r2 = await form4.collect({ symbols: ["ACME"], now, getFilings: async () => filings, fetchXml });
  assert.deepStrictEqual(fetched, ["https://www.sec.gov/A/a2.xml", "https://www.sec.gov/A/a1.xml"]);
  assert.equal(r2.rows, 1);
  await form4.collect({ symbols: ["ACME"], now, getFilings: async () => filings, fetchXml });
  assert.equal(fetched.length, 2); // nothing refetched
  const evs = await altEvents.list({ ticker: "ACME", kinds: ["insider"] });
  assert.equal(evs.length, 2);
  assert.equal(evs[0].direction, "buy");
});
