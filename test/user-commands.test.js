import test from "node:test";
import assert from "node:assert/strict";
import { db } from "../src/db.js";
import { parseBirthdayDate, handleBirthdaySet } from "../src/birthdayCommands.js";
import { handleRemindEdit } from "../src/reminderCommands.js";

test("birthday dates accept DD/MM and month names, reject nonsense", () => {
  const aug18 = { month: 8, day: 18 };
  for (const s of ["18/08", "18-8", "18 Aug", "Aug 18", "18 august"]) {
    assert.deepEqual(parseBirthdayDate(s), aug18, s);
  }
  for (const s of ["31/02", "13/13", "18 Foo", "tomorrow", ""]) {
    assert.equal(parseBirthdayDate(s), null, s);
  }
});

function stubDb(t, rows = []) {
  const original = db.prepare;
  t.after(() => {
    db.prepare = original;
  });
  const runs = [];
  db.prepare = (sql) => ({
    bind: (...params) => ({
      all: async () => ({ results: rows }),
      run: async () => runs.push({ sql, params }),
    }),
  });
  return runs;
}

const call = (userId, options) => ({
  guildId: "g",
  channelId: "c",
  user: { id: userId },
  member: { user: { id: userId }, permissions: "0", roles: [] },
  options: {
    data: [
      {
        options: Object.entries(options).map(([name, value]) => ({ name, value })),
      },
    ],
  },
});

test("anyone can set their own birthday, only managers can set others'", async (t) => {
  const runs = stubDb(t);
  assert.ok((await handleBirthdaySet(call("1", { date: "18/08" }))).success);
  assert.ok(
    (await handleBirthdaySet(call("1", { date: "18/08", user: "2" }))).error,
  );
  assert.equal(runs.length, 1);
});

test("reminder edit needs a field and the creator (or a manager)", async (t) => {
  const runs = stubDb(t, [{ id: "r1", created_by: "1" }]);
  assert.ok(
    (await handleRemindEdit(call("1", { id: "r1" }))).error,
    "no fields",
  );
  assert.ok(
    (await handleRemindEdit(call("2", { id: "r1", title: "x" }))).error,
    "stranger",
  );
  assert.ok(
    (await handleRemindEdit(call("1", { id: "r1", title: "x" }))).success,
  );
  assert.equal(runs.length, 1);
});
