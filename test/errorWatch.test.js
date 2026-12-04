require("./tmpdb");
const test = require("node:test");
const assert = require("node:assert");
const adb = require("../lib/db");

test("error alert: many 5xx in ten minutes tell the admins once, then an hour of quiet", async () => {
  await require("../lib/db/bootstrap").bootstrap();
  const admin = (await adb.one("INSERT INTO members (name, role, pinHash, passwordHash, isAdmin) VALUES ('Root', 'Admin', '', 'x', 1) RETURNING id")).id;
  const other = (await adb.one("INSERT INTO members (name, role, pinHash, passwordHash) VALUES ('Mem', 'Analyst', '', 'x') RETURNING id")).id;
  const ew = require("../lib/errorWatch"); ew._reset();
  process.env.ERROR_ALERT_THRESHOLD = "5";
  const t0 = Date.now();
  const tripped = [];
  for (let i = 0; i < 4; i++) tripped.push(await ew.record({ path: "/api/x", now: t0 + i * 1000 }));
  assert.deepStrictEqual(tripped, [false, false, false, false]);
  assert.strictEqual(await ew.record({ path: "/api/x", now: t0 + 5000 }), true);
  assert.strictEqual(await ew.record({ path: "/api/x", now: t0 + 6000 }), false, "cooldown");
  assert.strictEqual((await adb.many("SELECT id FROM notifications WHERE memberId = ? AND type = 'systemAlert'", [admin])).length, 1);
  assert.strictEqual((await adb.many("SELECT id FROM notifications WHERE memberId = ?", [other])).length, 0, "members are not told");
  ew._reset();
  assert.strictEqual(await ew.record({ now: t0 + 20 * 60 * 1000 }), false, "old errors fall out of the window");
  delete process.env.ERROR_ALERT_THRESHOLD;
});
