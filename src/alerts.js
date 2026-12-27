import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync, writeFileSync } from "node:fs";
import { format } from "node:util";
import { OWNER_ID } from "./utils/permissions.js";

// Posts errors to a Discord webhook, not through the bot: a dead bot can't report itself.
// Does nothing without DISCORD_ALERT_WEBHOOK. This repo is public, so the URL only ever lives in .env.
// The sites do the same through a private library, so changes to the rules belong in both.
const WINDOW_MS = 10 * 60_000;
const PING_AT = 10;
const CRASH_STAMP = "/tmp/red-bot-crash-alert"; // survives docker restarting the container

export function redact(text) {
  return text
    .slice(0, 10_000) // the patterns are slow on huge text
    .replace(/https:\/\/\S*\/api\/webhooks\/\S+/gi, "[webhook]")
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/gi, "$1")
    .replace(/\bBearer\s+\S+/gi, "[token]")
    .replace(/[\w-]{20,}\.[\w-]{5,}\.[\w-]{20,}/g, "[token]") // a Discord bot token
    .replace(/[^\s@"'<>(),=:]+@[^\s@"'<>(),]+\.[a-z]{2,}/gi, "[email]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]")
    .replace(/[\w-]{32,}/g, "[secret]")
    .slice(0, 1500);
}

// Not util.format for errors: it would print discord.js's requestBody, which holds people's messages.
const describe = (value) =>
  value instanceof Error
    ? `${value.stack ?? value.message}${value.cause ? `\nCause: ${value.cause.message ?? value.cause}` : ""}`
    : format(value);

/** The first of an error posts, its 10th within 10 minutes pings, the rest are dropped. */
export function createGrouper(now = Date.now) {
  const seen = new Map();
  return (text) => {
    for (const [key, s] of seen) if (now() - s.startedAt > WINDOW_MS) seen.delete(key);
    const key = text.split("\n")[0].replace(/\d+/g, "#").slice(0, 200);
    const s = seen.get(key) ?? { count: 0, startedAt: now() };
    s.count++;
    seen.set(key, s);
    return s.count === 1 ? "post" : s.count === PING_AT ? "ping" : "skip";
  };
}

export function buildMessage({ title, text, ping }) {
  const shown = redact(title).slice(0, 256);
  // Leave out lines the title already shows.
  const detail = redact(text).split("\n").filter((line) => !shown.endsWith(line)).join("\n");
  return {
    username: "Bot",
    ...(ping && { content: `<@${OWNER_ID}>` }), // mentions inside embeds don't notify
    allowed_mentions: ping ? { users: [OWNER_ID] } : { parse: [] },
    embeds: [
      {
        title: shown,
        description: detail || undefined,
        color: ping ? 0xdc2626 : 0xf59e0b,
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

async function postAlert(alert) {
  const url = process.env.DISCORD_ALERT_WEBHOOK;
  if (!url) return false;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(buildMessage(alert)),
    signal: AbortSignal.timeout(5000),
  });
  return res.ok;
}

// Marks the async context of a send, so errors logged by the alert code itself are not alerts.
const sending = new AsyncLocalStorage();

/** Mirror console.error to Discord. Never throws. */
export function installAlerts(target = console, send = postAlert) {
  const original = target.error.bind(target);
  const group = createGrouper();
  target.error = (...args) => {
    original(...args);
    if (sending.getStore()) return;
    sending.run(true, async () => {
      try {
        const text = args.map(describe).join(" ");
        const action = group(text);
        if (action === "skip") return;
        const title = text.split("\n")[0];
        await send({
          title: action === "ping" ? `${PING_AT} times in 10 minutes: ${title}` : title,
          text,
          ping: action === "ping",
        });
      } catch {
        // Alerts must never break the bot.
      }
    });
  };
}

let reporting; // the process stays alive while reporting, so more errors can arrive; they share the one report

/** Logs a fatal error and reports it; await this before process.exit. Pings at most once per 10 minutes, even in a restart loop. Never throws. */
export function reportCrash(title, err, options) {
  sending.run(true, () => console.error(`${title}:`, err)); // logged, but not sent a second time
  return (reporting ??= sendCrash(title, err, options).finally(() => (reporting = undefined)));
}

async function sendCrash(title, err, { send = postAlert, stampPath = CRASH_STAMP, now = Date.now() } = {}) {
  try {
    let last = -Infinity;
    try {
      last = Number(readFileSync(stampPath, "utf8"));
    } catch {
      // No crash reported yet.
    }
    if (now - last < WINDOW_MS) return;
    if (await send({ title, text: describe(err), ping: true })) writeFileSync(stampPath, String(now));
  } catch {
    // Nothing more can be done while exiting.
  }
}
