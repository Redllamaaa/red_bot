import { createHash } from "node:crypto";
import { db } from "./db.js";
import { sendReminderMessage, sendBirthdayMessage } from "./discord.js";
import {
  isWithinActiveWindow,
  nextWindowStart,
  computeNextEligible,
} from "./scheduling.js";
import { markTick, startStallWatchdog } from "./stallAlert.js";
import { birthdayOccursOn, processBirthday } from "./birthdayProcessing.js";

let client;

/** Starts the polling loop that sends due reminders and birthdays. */
export function startBackgroundJobs(discordClient) {
  client = discordClient;
  startStallWatchdog(client);
  scheduleNextReminderCheck(0);
}

let reminderCheckInFlight = false;

function scheduleNextReminderCheck(delayMs) {
  setTimeout(async () => {
    if (reminderCheckInFlight) {
      scheduleNextReminderCheck(60000);
      return;
    }

    reminderCheckInFlight = true;

    try {
      await processDueReminders();
      await processDueBirthdays();
    } catch (err) {
      console.error("Unhandled error in background processing:", err);
    } finally {
      reminderCheckInFlight = false;
      markTick();
      scheduleNextReminderCheck(60000);
    }
  }, delayMs);
}

/**
 * Runs `worker` over `items` with at most `limit` in flight at once.
 */
async function mapWithConcurrency(items, limit, worker) {
  const queue = [...items];
  const results = [];

  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (queue.length) {
        const item = queue.shift();

        try {
          results.push(await worker(item));
        } catch (err) {
          console.error("Background item failed:", err);
        }
      }
    },
  );

  await Promise.all(runners);
  return results;
}

const REMINDER_PROCESSING_CONCURRENCY = 8;
// Discord: unknown channel, missing access, DMs closed, missing permissions.
const PERMANENT_SEND_ERRORS = new Set([10003, 50001, 50007, 50013]);
const REMINDER_CLAIM_MS = 2 * 60 * 1000;

function reminderNonce(reminderId, dueAt) {
  return createHash("sha256")
    .update(`${reminderId}:${dueAt}`)
    .digest("hex")
    .slice(0, 25);
}

/**
 * Process normal reminders.
 */
async function processDueReminders() {
  const now = new Date();
  const startedAt = Date.now();

  try {
    const queryStartedAt = Date.now();
    const { results: due } = await db
      .prepare(
        `SELECT id, channel_id, created_by, type, title, message, ping_role_id,
                interval_minutes, schedule_text, active_hours_start, active_hours_end,
                timezone, command_name, snooze_enabled, monthly_anchor_day,
                last_sent_at, next_eligible_at, processing_until, enabled
         FROM reminders
         WHERE enabled = 1
           AND next_eligible_at <= ?
           AND (processing_until IS NULL OR processing_until <= ?)
         ORDER BY next_eligible_at ASC
         LIMIT 100`,
      )
      .bind(now.toISOString(), now.toISOString())
      .all();
    const queryMs = Date.now() - queryStartedAt;

    let claimedCount = 0;
    for (let i = 0; i < due.length; i += REMINDER_PROCESSING_CONCURRENCY) {
      const batch = due
        .slice(i, i + REMINDER_PROCESSING_CONCURRENCY)
        .map((reminder) => ({ reminder, token: crypto.randomUUID() }));
      const claimTime = new Date();
      const claims = await db.batch(
        batch.map(({ reminder, token }) => ({
          sql: `UPDATE reminders
                SET processing_token = ?, processing_until = ?
                WHERE id = ? AND enabled = 1 AND next_eligible_at = ?
                  AND (processing_until IS NULL OR processing_until <= ?)
                RETURNING id`,
          params: [
            token,
            new Date(claimTime.getTime() + REMINDER_CLAIM_MS).toISOString(),
            reminder.id,
            reminder.next_eligible_at,
            claimTime.toISOString(),
          ],
        })),
      );
      const claimed = batch.filter(
        (_, index) => claims[index]?.results?.length,
      );
      claimedCount += claimed.length;

      const updates = (
        await mapWithConcurrency(
          claimed,
          REMINDER_PROCESSING_CONCURRENCY,
          ({ reminder, token }) => processReminder(reminder, now, token),
        )
      ).filter(Boolean);
      if (updates.length) await db.batch(updates);
    }

    const elapsedMs = Date.now() - startedAt;
    if (queryMs >= 2000 || elapsedMs >= 10000 || due.length === 100) {
      console.info(
        `Reminder pass: ${due.length} due, ${claimedCount} claimed, D1 query ${queryMs}ms, total ${elapsedMs}ms${due.length === 100 ? ", batch limit reached" : ""}`,
      );
    }
  } catch (err) {
    console.error("Error processing due reminders:", err);
  }
}

/**
 * Sends (or reschedules) a single due reminder.
 */
async function processReminder(reminder, now, claimToken) {
  const dueAt = reminder.next_eligible_at;

  try {
    let nextEligible;
    let lastSentAt = reminder.last_sent_at;
    let enabled = reminder.enabled;

    if (!isWithinActiveWindow(reminder, now)) {
      nextEligible = nextWindowStart(reminder, now);
    } else {
      await sendReminderMessage(
        client,
        {
          ...reminder,
          last_sent_at: now.toISOString(),
          // A once-reminder that already fired is deleted after this send, so no snooze buttons.
          ...(reminder.type === "once" && reminder.last_sent_at ? { snooze_enabled: 0 } : {}),
        },
        reminderNonce(reminder.id, dueAt),
      );
      lastSentAt = now.toISOString();

      if (reminder.type === "once") {
        if (reminder.snooze_enabled && !reminder.last_sent_at) {
          // Keep it active for snoozing without making it due again immediately.
          nextEligible = new Date(
            now.getTime() + 100 * 365 * 24 * 60 * 60 * 1000,
          );
        } else {
          enabled = 0;
          nextEligible = new Date(dueAt);
        }
      } else {
        nextEligible = computeNextEligible(reminder, now);
      }
    }

    if (!enabled) {
      return {
        sql: `DELETE FROM reminders WHERE id = ? AND processing_token = ?`,
        params: [reminder.id, claimToken],
      };
    }
    return {
      sql: `UPDATE reminders
            SET last_sent_at = ?, next_eligible_at = ?, enabled = ?,
                processing_token = NULL, processing_until = NULL
            WHERE id = ? AND enabled = 1 AND processing_token = ?`,
      params: [
        lastSentAt,
        nextEligible.toISOString(),
        enabled,
        reminder.id,
        claimToken,
      ],
    };
  } catch (err) {
    console.error(`Failed to process reminder ${reminder.id}:`, err.message);
    if (!PERMANENT_SEND_ERRORS.has(err.code)) return; // transient: retry next pass

    client.users
      .send(
        reminder.created_by,
        `I couldn't post your reminder "${reminder.title}", so I turned it off: ${err.message}`,
      )
      .catch(() => {});
    return {
      sql: `DELETE FROM reminders WHERE id = ? AND processing_token = ?`,
      params: [reminder.id, claimToken],
    };
  }
}

/**
 * Process birthdays that are due today.
 *
 * Birthday reminders always use UTC:
 *
 *   month = UTC month
 *   day   = UTC day
 *   send  = 09:00 UTC
 *
 * The worker runs every minute, so we don't store a next_eligible_at.
 * last_sent_year makes the operation idempotent.
 */
async function processDueBirthdays() {
  const now = new Date();

  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  const day = now.getUTCDate();

  // Birthday reminders are only sent at 10:00 UTC.
  if (now.getUTCHours() !== 10) {
    return;
  }

  try {
    const { results: birthdays } = await db
      .prepare(
        `SELECT *
         FROM birthdays
         WHERE enabled = 1
           AND (month = ? AND day = ? OR (month = 2 AND day = 29 AND ? = 1))
           AND (last_sent_year IS NULL OR last_sent_year < ?)
         ORDER BY id ASC
         LIMIT 100`,
      )
      .bind(month, day, birthdayOccursOn(2, 29, now) ? 1 : 0, year)
      .all();

    if (!birthdays.length) {
      return;
    }

    await mapWithConcurrency(
      birthdays,
      REMINDER_PROCESSING_CONCURRENCY,
      (birthday) => processBirthdayForGuild(birthday, now, year),
    );
  } catch (err) {
    console.error("Error processing birthdays:", err);
  }
}

function processBirthdayForGuild(birthday, now, year) {
  return processBirthday(
    birthday,
    now,
    year,
    (row) => sendBirthdayMessage(client, row),
    (sentYear, updatedAt, id) =>
      db
        .prepare(
          `UPDATE birthdays
           SET last_sent_year = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .bind(sentYear, updatedAt, id)
        .run(),
  );
}
