import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildMessage, createGrouper, installAlerts, redact, reportCrash } from "../src/alerts.js";

const MIN = 60_000;

test("secrets and personal data are removed", () => {
  const token = "MTIz".repeat(6) + ".Gabcde." + "x".repeat(38);
  const out = redact(`x@y.co 81.2.69.142 Bearer abc.def ${token} https://a.uk/p?token=1 https://discord.com/api/webhooks/1/tok`);
  for (const s of ["x@y.co", "81.2.69.142", "abc.def", "Gabcde", "xxxx", "token=1", "/tok"]) assert.ok(!out.includes(s), s);
});

test("posts once, pings at the 10th, then stays quiet until the window passes", () => {
  let now = 0;
  const group = createGrouper(() => now);
  const got = [];
  for (let i = 0; i < 12; i++) got.push(group(`Failed reminder ${i}`));
  assert.deepEqual(got, ["post", ...Array(8).fill("skip"), "ping", "skip", "skip"]);
  now = 10 * MIN + 1;
  assert.equal(group("Failed reminder 1"), "post");
});

test("console.error still prints and is sent; sending never loops", async () => {
  const printed = [];
  const sent = [];
  const target = { error: (...a) => printed.push(a) };
  installAlerts(target, async (a) => {
    sent.push(a);
    target.error("discord unreachable");
  });
  target.error("Command failed:", new Error("boom"));
  await new Promise((r) => setImmediate(r));
  assert.equal(printed.length, 2);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].ping, false);
  assert.match(sent[0].text, /boom/);
});

test("a crash loop pings once per 10 minutes, across restarts", async () => {
  const stampPath = join(mkdtempSync(join(tmpdir(), "alerts-")), "stamp");
  const sent = [];
  const send = async (a) => (sent.push(a), true);
  await reportCrash("Crashed", new Error("x"), { send, stampPath, now: 100 * MIN });
  await reportCrash("Crashed", new Error("x"), { send, stampPath, now: 101 * MIN });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].ping, true);
  await reportCrash("Crashed", new Error("x"), { send, stampPath, now: 111 * MIN });
  assert.equal(sent.length, 2);
});

test("a crash that couldn't be reported is tried again after the restart, and never throws", async () => {
  const stampPath = join(mkdtempSync(join(tmpdir(), "alerts-")), "stamp");
  await reportCrash("Crashed", new Error("x"), { send: async () => { throw new Error("no network"); }, stampPath, now: MIN });
  await reportCrash("Crashed", new Error("x"), { send: async () => false, stampPath, now: MIN });
  const sent = [];
  await reportCrash("Crashed", new Error("x"), { send: async (a) => sent.push(a), stampPath, now: 2 * MIN });
  assert.equal(sent.length, 1);
});

test("a failed Discord request never includes the message it was sending", async () => {
  const sent = [];
  const target = { error: () => {} };
  installAlerts(target, async (a) => sent.push(a));
  const err = Object.assign(new Error("Missing Access", { cause: new Error("why") }), {
    requestBody: { json: { content: "Sam private reminder" } },
  });
  target.error("Failed:", err);
  await new Promise((r) => setImmediate(r));
  assert.match(sent[0].text, /Missing Access/);
  assert.match(sent[0].text, /why/);
  assert.doesNotMatch(sent[0].text, /private/);
});

test("several crashes at once share one report, and all wait for it", async () => {
  const stampPath = join(mkdtempSync(join(tmpdir(), "alerts-")), "stamp");
  let sent = 0;
  let done = 0;
  const send = async () => {
    sent++;
    await new Promise((r) => setTimeout(r, 30));
    done++;
    return true;
  };
  const crash = () => reportCrash("Crashed", new Error("x"), { send, stampPath, now: 100 * MIN });
  crash();
  await crash();
  assert.deepEqual([sent, done], [1, 1]);
});

test("the title isn't repeated in the message", () => {
  const body = (title, text) => buildMessage({ title, text }).embeds[0].description;
  assert.equal(body("failed: x", "failed: x"), undefined);
  assert.equal(body("10 times in 10 minutes: failed: x", "failed: x\ncause"), "cause");
});
