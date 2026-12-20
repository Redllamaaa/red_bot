import assert from "node:assert/strict";
import { test } from "node:test";
import { checkStall, STALL_MS } from "../src/stallAlert.js";

test("alerts once on stall, once on recovery, otherwise silent", () => {
  const t0 = 1_000_000;
  let r = checkStall({ lastTickAt: t0, now: t0 + STALL_MS, alerted: false });
  assert.equal(r.message, null);
  r = checkStall({ lastTickAt: t0, now: t0 + STALL_MS + 1, alerted: false });
  assert.match(r.message, /hasn't finished/);
  assert.equal(r.alerted, true);
  r = checkStall({ lastTickAt: t0, now: t0 + STALL_MS * 2, alerted: true });
  assert.equal(r.message, null);
  r = checkStall({ lastTickAt: t0 + STALL_MS * 2, now: t0 + STALL_MS * 2 + 1, alerted: true });
  assert.match(r.message, /running again/);
  assert.equal(r.alerted, false);
});
