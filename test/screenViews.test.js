require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const express = require("express");
const adb = require("../lib/db");

let server, base, boId, annId, who = { id: 1, name: "Ann", isAdmin: false };
test.before(async () => {
  await require("../lib/db/bootstrap").bootstrap();
  require("../middleware/auth").requireSignedIn = (req, res, next) => { req.member = who; next(); };   // before the route destructures it
  const app = express().use(express.json()).use("/api", require("../routes/screenViews"));
  server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  base = `http://127.0.0.1:${server.address().port}/api/data/screen-views`;
  const ann = (await adb.one("INSERT INTO members (name, role, pinHash) VALUES ('Ann', 'Analyst', '') RETURNING id")).id;
  const bo = (await adb.one("INSERT INTO members (name, role, pinHash) VALUES ('Bo', 'Analyst', '') RETURNING id")).id;
  annId = ann; who = { id: ann, name: "Ann", isAdmin: false }; boId = bo;
});
test.after(() => server?.close());
const call = (method, url = base, body) => fetch(url, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

test("saved views: save, list with author, keep only known filters, authors delete their own", async () => {
  assert.strictEqual((await call("POST", base, { name: "", filters: { sector: "Energy" } })).status, 400);
  assert.strictEqual((await call("POST", base, { name: "Empty", filters: { nonsense: "1" } })).status, 400);
  const made = await (await call("POST", base, { name: "Cheap energy", filters: { sector: "Energy", peMax: 12, evil: "x" } })).json();
  assert.deepStrictEqual(made.filters, { sector: "Energy", peMax: "12" });
  const list = (await (await call("GET")).json()).views;
  assert.deepStrictEqual([list[0].name, list[0].author, list[0].mine], ["Cheap energy", "Ann", true]);
  who = { id: boId, name: "Bo", isAdmin: false };
  assert.strictEqual((await call("DELETE", `${base}/${made.id}`)).status, 403);
  who = { id: annId, name: "Ann", isAdmin: false };
  assert.strictEqual((await call("DELETE", `${base}/${made.id}`)).status, 200);
  assert.strictEqual((await (await call("GET")).json()).views.length, 0);
});
