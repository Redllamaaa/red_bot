import { OWNER_ID } from "./utils/permissions.js";

export const STALL_MS = 5 * 60_000;
const CHECK_MS = 60_000;

let lastTickAt = Date.now();
export const markTick = (now = Date.now()) => {
  lastTickAt = now;
};

/** Pure state step: returns the DM to send (or null) and the new `alerted` flag. */
export function checkStall({ lastTickAt, now, alerted, thresholdMs = STALL_MS }) {
  const stalledMs = now - lastTickAt;
  if (stalledMs > thresholdMs && !alerted) {
    return {
      alerted: true,
      message: `⚠️ Reminder loop hasn't finished a pass in ${Math.round(stalledMs / 60_000)} min.`,
    };
  }
  if (stalledMs <= thresholdMs && alerted) {
    return { alerted: false, message: "✅ Reminder loop is running again." };
  }
  return { alerted, message: null };
}

/**
 * DMs the owner once when the loop stalls and once when it recovers.
 * ponytail: an in-process watchdog; it can't report a dead process, only a hung loop.
 */
export function startStallWatchdog(client) {
  let alerted = false;
  markTick();
  return setInterval(async () => {
    const r = checkStall({ lastTickAt, now: Date.now(), alerted });
    alerted = r.alerted;
    if (!r.message) return;
    try {
      await client.users.send(OWNER_ID, r.message);
    } catch (err) {
      console.error("Failed to send stall alert:", err.message);
    }
  }, CHECK_MS);
}
