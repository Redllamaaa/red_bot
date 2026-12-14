import test from "node:test";
import assert from "node:assert/strict";
import { sendBirthdayMessage } from "../src/discord.js";

const mk = (sent, failChannel) => ({
  users: { fetch: async () => ({ send: async () => sent.push("dm") }) },
  channels: {
    fetch: async () => ({
      isTextBased: () => true,
      send: async () => {
        if (failChannel) throw new Error("nope");
        sent.push("channel");
      },
    }),
  },
});
const b = { id: "1", guild_id: "dm:42", user_id: "42", channel_id: "dm", extra_channel_id: "123456789012345678" };

test("DM birthday also posts to extra channel", async () => {
  const sent = [];
  await sendBirthdayMessage(mk(sent), b);
  assert.deepEqual(sent.sort(), ["channel", "dm"]);
});

test("extra channel failure doesn't fail the DM", async () => {
  const sent = [];
  await sendBirthdayMessage(mk(sent, true), b);
  assert.deepEqual(sent, ["dm"]);
});
