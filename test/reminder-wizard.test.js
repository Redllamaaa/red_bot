import test from "node:test";
import assert from "node:assert/strict";
import { db } from "../src/db.js";
import {
  handleWizardButton,
  handleWizardModalSubmit,
} from "../src/reminderWizard.js";

test("wizard in a DM: anyone can create a reminder, stored under the dm scope", async (t) => {
  const original = db.prepare;
  t.after(() => {
    db.prepare = original;
  });
  const inserts = [];
  db.prepare = (sql) => ({
    bind: (...params) => ({
      first: async () => null,
      all: async () => ({ results: [] }),
      run: async () => sql.includes("INSERT INTO reminders") && inserts.push(params),
    }),
  });

  const dm = { guildId: null, channelId: "123", user: { id: "1" }, locale: "en-US" };
  const fields = { message: "hi", time: "in 2 hours", every: "3h" };

  for (const type of ["once", "repeat"]) {
    let sessionId, review;
    await handleWizardButton({
      ...dm,
      customId: `rw:type:${type}`,
      showModal: async (m) => (sessionId = m.data.custom_id.split(":")[3]),
    });
    assert.ok(sessionId, `${type}: modal opens without a server role`);

    await handleWizardModalSubmit({
      ...dm,
      customId: `rw:modal:${type}:${sessionId}`,
      fields: { getTextInputValue: (id) => fields[id] ?? "" },
      reply: async (m) => (review = m),
    });
    const ids = review.components.flatMap((r) => r.components.map((c) => c.data.custom_id));
    assert.ok(!ids.some((id) => id.startsWith("rw:role:")), "no role picker in DMs");

    await handleWizardButton({
      ...dm,
      customId: `rw:confirm:${sessionId}`,
      deferUpdate: async () => {},
      editReply: async () => {},
    });
  }

  assert.equal(inserts.length, 2);
  for (const [, guildId, channelId] of inserts) {
    assert.deepEqual([guildId, channelId], ["dm", "dm"]);
  }
});
