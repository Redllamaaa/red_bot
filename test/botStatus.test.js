import assert from "node:assert/strict";
import { test } from "node:test";
import { ensureStatusTables, installLogCapture, startHeartbeat, syncNames, writeHeartbeat } from "../src/botStatus.js";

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

test("syncNames upserts guild, channel, role and user names", async () => {
  const batches = [];
  const db = {
    prepare: () => ({ all: async () => ({ results: [{ id: "u1" }, { id: "gone" }] }) }),
    batch: async (stmts) => batches.push(stmts),
  };
  const map = (items) => ({ values: () => items.values() });
  const client = {
    guilds: {
      cache: new Map([
        ["g1", { id: "g1", name: "Guild", channels: { cache: map([{ id: "c1", name: "general" }]) }, roles: { cache: map([{ id: "r1", name: "Mod" }]) } }],
        ["g2", { id: "g2", name: "Other", channels: { cache: map([{ id: "c2", name: "general" }]) }, roles: { cache: map([]) } }],
      ]),
    },
    users: {
      fetch: async (id) => {
        if (id === "gone") throw new Error("unknown user");
        return { globalName: null, username: "alice" };
      },
    },
  };

  await syncNames(client, db);

  assert.deepEqual(
    batches.flat().map((s) => s.params),
    [
      ["guild", "g1", "Guild", "g1"],
      ["channel", "c1", "general", "g1"],
      ["role", "r1", "Mod", "g1"],
      ["guild", "g2", "Other", "g2"],
      ["channel", "c2", "general", "g2"],
      ["user", "u1", "alice", null],
    ],
  );
});

test("ensureStatusTables adds bot_names.guild_id only when it is missing", async () => {
  for (const [columns, alters] of [[["kind"], 1], [["kind", "guild_id"], 0]]) {
    const ran = [];
    const db = {
      prepare: (sql) => ({
        run: async () => ran.push(sql),
        all: async () => ({ results: columns.map((name) => ({ name })) }),
      }),
    };
    await ensureStatusTables(db);
    assert.equal(ran.filter((s) => s.startsWith("ALTER")).length, alters);
  }
});

test("only a successful heartbeat pings the healthcheck URL", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  t.mock.method(console, "warn", () => {});
  const pinged = t.mock.method(globalThis, "fetch", async () => ({}));
  const before = process.env.HEALTHCHECK_URL;
  process.env.HEALTHCHECK_URL = "https://example.test/ping";
  t.after(() => {
    if (before === undefined) delete process.env.HEALTHCHECK_URL;
    else process.env.HEALTHCHECK_URL = before;
  });
  const client = { guilds: { cache: [] } };

  for (const [failRuns, pings] of [[true, 0], [false, 1]]) {
    startHeartbeat(client, fakeDb({ failRuns }));
    await new Promise((r) => setImmediate(r));
    assert.equal(pinged.mock.callCount(), pings);
  }
});
