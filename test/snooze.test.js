import test from "node:test";
import assert from "node:assert/strict";
import { db } from "../src/db.js";
import { handleSnoozeButton } from "../src/snooze.js";

const sentAt = "2026-12-21T10:00:00.000Z";

function fakeInteraction({ failEdit = false } = {}) {
  const calls = [];
  return {
    calls,
    customId: `reminder:snooze:30m:r1:${Date.parse(sentAt)}`,
    user: { id: "u1" },
    deferred: false,
    async deferReply() {
      calls.push("defer");
      this.deferred = true;
    },
    async editReply({ content }) {
      calls.push(content);
      if (failEdit) throw Object.assign(new Error("Unknown interaction"), { code: 10062 });
    },
  };
}

function stubDb(t) {
  const original = db.prepare;
  t.after(() => (db.prepare = original));
  db.prepare = (sql) => ({
    bind: () => ({
      all: async () => ({
        results: sql.startsWith("SELECT")
          ? [{ id: "r1", created_by: "u1", last_sent_at: sentAt, next_eligible_at: sentAt, snooze_enabled: 1, enabled: 1 }]
          : [{ id: "r1" }],
      }),
    }),
  });
}

test("snooze acks before touching D1, then edits in the result", async (t) => {
  stubDb(t);
  const i = fakeInteraction();
  await handleSnoozeButton(i);
  assert.equal(i.calls[0], "defer");
  assert.match(i.calls[1], /Snoozed for 30 minutes/);
});

test("snooze swallows a failing reply instead of throwing", async (t) => {
  stubDb(t);
  const i = fakeInteraction({ failEdit: true });
  await assert.doesNotReject(handleSnoozeButton(i));
  assert.match(i.calls.at(-1), /Something went wrong/);
});
