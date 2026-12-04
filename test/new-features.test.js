import test from "node:test";
import assert from "node:assert/strict";
import { db } from "../src/db.js";
import { choose, eightBall, rollDice } from "../src/utilities.js";
import { handleConfigCommand, handleRemindMe } from "../src/commands.js";
import { sendReminderMessage } from "../src/discord.js";
import { checkPermission, OWNER_ID } from "../src/utils/permissions.js";
import {
  guildConfigCache,
  loadGuildConfigs,
  setGuildConfig,
} from "../src/utils/guildSettings.js";
import { handleRemindModalSubmit } from "../src/contextRemind.js";

function stubDb(t, rows = []) {
  const original = db.prepare;
  t.after(() => {
    db.prepare = original;
    guildConfigCache.clear();
  });
  const calls = [];
  db.prepare = (sql) => {
    const exec = (params) => ({
      all: async () => ({ results: rows }),
      run: async () => calls.push({ sql, params }),
    });
    return { ...exec([]), bind: (...params) => exec(params) };
  };
  return calls;
}

const call = (userId, options, extra = {}) => ({
  guild_id: "g",
  channel_id: "c",
  user: { id: userId },
  member: { user: { id: userId }, permissions: "0", roles: [] },
  data: {
    subcommand: extra.sub,
    options: Object.entries(options).map(([name, value]) => ({ name, value })),
  },
  ...extra,
});

test("/roll validates input and totals correctly", () => {
  assert.match(rollDice("d20").success, /🎲 \*\*\d+\*\*/);
  assert.match(rollDice("3d6+2").success, /\(\d \+ \d \+ \d\+2\)/);
  for (const bad of ["", "d1", "21d6", "d1001", "abc", "2d6*3"]) {
    assert.ok(rollDice(bad).error, bad);
  }
  const t = Number(/\*\*(\d+)\*\*/.exec(rollDice("1d2+10").success)[1]);
  assert.ok(t === 11 || t === 12);
});

test("/choose needs 2-25 options and picks one of them", () => {
  assert.ok(choose("only").error);
  assert.ok(choose(Array(26).fill("x").join(",")).error);
  assert.match(choose("a, b | c").success, /\*\*(a|b|c)\*\*/);
  assert.match(eightBall("will it?").success, /will it\?/);
});

test("/remind me stores a DM reminder and needs exactly one of time/every", async (t) => {
  const calls = stubDb(t);
  assert.ok((await handleRemindMe(call("1", { message: "m" }))).error);
  assert.ok(
    (
      await handleRemindMe(
        call("1", { message: "m", time: "in 1 hour", every: "every day" }),
      )
    ).error,
  );
  assert.ok(
    (await handleRemindMe(call("1", { message: "m", time: "in 1 hour" })))
      .success,
  );
  const insert = calls.find((c) => /INSERT INTO reminders/.test(c.sql));
  assert.equal(insert.params[2], "dm");
  assert.equal(insert.params[3], "1");
});

test("DM reminders go to the creator, with no pings", async () => {
  const sent = [];
  const client = {
    users: {
      fetch: async (id) => ({ send: async (m) => sent.push({ id, ...m }) }),
    },
    channels: { fetch: () => assert.fail("must not fetch a channel") },
  };
  await sendReminderMessage(client, {
    id: "r",
    channel_id: "dm",
    created_by: "42",
    title: "T",
    message: "hello",
    type: "once",
    ping_role_id: null,
    last_sent_at: new Date().toISOString(),
  });
  assert.equal(sent[0].id, "42");
  assert.equal(sent[0].content, "");
  assert.deepEqual(sent[0].allowedMentions, { parse: [] });
});

test("per-server manager role adds to, not replaces, existing access", async (t) => {
  stubDb(t);
  const withRole = (roleId, id = "9") => ({
    guild_id: "g",
    user: { id },
    member: {
      user: { id },
      permissions: "0",
      roles: { cache: new Set([roleId]) },
    },
  });
  assert.ok(
    checkPermission(withRole("R"), "MANAGE_BIRTHDAYS").error,
    "before config",
  );
  await setGuildConfig("g", { manager_role_id: "R" });
  assert.equal(checkPermission(withRole("R"), "MANAGE_BIRTHDAYS"), null);
  assert.ok(checkPermission(withRole("other"), "MANAGE_BIRTHDAYS").error);
  assert.equal(
    checkPermission(withRole("other", OWNER_ID), "MANAGE_BIRTHDAYS"),
    null,
  );
});

test("config: admin only, validates columns, creates its table at boot", async (t) => {
  const calls = stubDb(t);
  await loadGuildConfigs();
  assert.match(calls[0].sql, /CREATE TABLE IF NOT EXISTS guild_config/);
  await assert.rejects(setGuildConfig("g", { "x; DROP TABLE reminders": 1 }));

  const nonAdmin = call("1", {}, { sub: "view" });
  assert.ok((await handleConfigCommand(nonAdmin)).error);

  const admin = call("1", { role: "R" }, { sub: "manager_role" });
  admin.member.permissions = "8";
  assert.ok((await handleConfigCommand(admin)).success);
  assert.equal(guildConfigCache.get("g").manager_role_id, "R");
});

test("remind-this-message modal creates a DM reminder with a jump link", async (t) => {
  const calls = stubDb(t);
  const replies = [];
  await handleRemindModalSubmit({
    customId: "ctxremind:CH:MSG",
    guildId: "G",
    user: { id: "1" },
    locale: "en-US",
    deferReply: async () => {},
    editReply: async (r) => replies.push(r),
    fields: {
      getTextInputValue: (k) => (k === "time" ? "in 2 hours" : "check this"),
    },
  });
  const insert = calls.find((c) => /INSERT INTO reminders/.test(c.sql));
  assert.equal(insert.params[2], "dm");
  assert.equal(
    insert.params[5],
    "check this\nhttps://discord.com/channels/G/CH/MSG",
  );
  assert.match(replies[0].content, /DM/);
});
