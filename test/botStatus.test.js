import assert from "node:assert/strict";
import { test } from "node:test";
import { installLogCapture, writeHeartbeat } from "../src/botStatus.js";

function fakeDb({ failRuns = false } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        bind: (...params) => ({
          run: async () => {
            calls.push({ sql, params });
            if (failRuns) throw new Error("d1 down");
            return {};
          },
        }),
      };
    },
  };
}

test("heartbeat upserts status, records the beat and prunes at 7 days", async () => {
  const db = fakeDb();
  const now = new Date("2026-12-05T12:00:00.000Z");
  await writeHeartbeat(db, {
    guilds: [{ id: "1", name: "g" }],
    startedAt: "2026-12-05T11:00:00.000Z",
    version: "1.0.0",
    now,
  });

  assert.equal(db.calls.length, 4);
  assert.deepEqual(db.calls[0].params, [
    now.toISOString(),
    "2026-12-05T11:00:00.000Z",
    "1.0.0",
    '[{"id":"1","name":"g"}]',
  ]);
  assert.deepEqual(db.calls[2].params, ["2026-11-28T12:00:00.000Z"]);
});

test("log capture records truncated errors and keeps console output", async () => {
  const db = fakeDb();
  const seen = [];
  const target = { error: (...a) => seen.push(a), warn: () => {} };
  installLogCapture(db, target);

  target.error("boom", "x".repeat(2000));
  await new Promise((r) => setImmediate(r));

  assert.equal(seen.length, 1);
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].params[0], "error");
  assert.equal(db.calls[0].params[1].length, 1000);
});

test("a failing log insert neither throws nor loops", async () => {
  const db = fakeDb({ failRuns: true });
  const target = { error: () => {}, warn: () => {} };
  installLogCapture(db, target);

  assert.doesNotThrow(() => target.error("boom"));
  await new Promise((r) => setImmediate(r));
  assert.equal(db.calls.length, 1);
});

test("warnings emitted while inserting are not captured again", async () => {
  const db = {
    calls: 0,
    prepare() {
      return {
        bind: () => ({
          run: async () => {
            db.calls++;
            target.warn("D1 request failed, retrying");
            return {};
          },
        }),
      };
    },
  };
  const target = { error: () => {}, warn: () => {} };
  installLogCapture(db, target);

  target.error("boom");
  await new Promise((r) => setImmediate(r));
  assert.equal(db.calls, 1);
});
