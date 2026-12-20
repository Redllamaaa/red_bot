import test from "node:test";
import assert from "node:assert/strict";
import { PermissionsBitField } from "discord.js";
import { db } from "../src/db.js";
import {
  checkPermission,
  isAdmin,
  OWNER_ID,
} from "../src/utils/permissions.js";
import { handleRemindDelete } from "../src/reminderCommands.js";

const member = (permissions = "0", roles = [], id = "42") => ({
  user: { id },
  permissions,
  roles,
});

test("isAdmin handles a PermissionsBitField and a raw API bit string", () => {
  const admin = PermissionsBitField.Flags.Administrator;
  assert.equal(
    isAdmin({ member: member(new PermissionsBitField(admin)) }),
    true,
  );
  assert.equal(isAdmin({ member: member(String(admin)) }), true);
  assert.equal(isAdmin({ member: member("0") }), false);
  assert.equal(isAdmin({}), false);
});

test("checkPermission lets the owner through and blocks everyone else", () => {
  assert.equal(
    checkPermission({ user: { id: OWNER_ID } }, "MANAGE_BIRTHDAYS"),
    null,
  );
  assert.ok(checkPermission({ member: member() }, "MANAGE_BIRTHDAYS").error);
});

test("reminder delete: creator or manager may delete, others may not", async (t) => {
  const originalPrepare = db.prepare;
  t.after(() => {
    db.prepare = originalPrepare;
  });
  const updates = [];
  db.prepare = (sql) => ({
    bind: () => ({
      all: async () => ({ results: [{ id: "r1", created_by: "42" }] }),
      run: async () => updates.push(sql),
    }),
  });

  const del = (user) =>
    handleRemindDelete({
      guildId: "g",
      user: { id: user },
      member: member("0", [], user),
      options: { data: [{ options: [{ name: "id", value: "r1" }] }] },
    });

  assert.ok((await del("42")).success, "creator");
  assert.ok((await del(OWNER_ID)).success, "owner");
  assert.ok((await del("7")).error, "stranger");
  assert.equal(updates.length, 2);
});
