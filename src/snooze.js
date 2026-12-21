import { MessageFlags } from "discord.js";
import { db } from "./db.js";

/** Handles a `reminder:snooze:<30m|1h>:<id>:<sentAtMs>` button click. */
export async function handleSnoozeButton(interaction) {
  // Two D1 round-trips can outlast Discord's 3s ack window, so ack first.
  const say = (content) => interaction.editReply({ content });
  const [, , duration, reminderId, sentAt] = interaction.customId.split(":");
  const snoozeMinutes =
    duration === "30m" ? 30 : duration === "1h" ? 60 : null;

  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    if (!snoozeMinutes || !/^\d{13}$/.test(sentAt || "")) {
      await say("Invalid snooze duration.");
      return;
    }

    const { results } = await db
      .prepare(
        `SELECT id, created_by, last_sent_at, next_eligible_at, snooze_enabled, enabled FROM reminders WHERE id = ?`,
      )
      .bind(reminderId)
      .all();

    const reminder = results[0];

    if (!reminder) {
      await say("That reminder no longer exists.");
      return;
    }
    if (!reminder.enabled) {
      await say("That reminder is no longer active.");
      return;
    }
    if (Date.parse(reminder.last_sent_at) !== Number(sentAt)) {
      await say("That reminder has changed; use the latest reminder message to snooze it.");
      return;
    }
    if (reminder.created_by !== interaction.user.id) {
      await say("Only the person who created this reminder can snooze it.");
      return;
    }
    if (!reminder.snooze_enabled) {
      await say("Snoozing is disabled for this reminder.");
      return;
    }

    const snoozedUntil = new Date(Date.now() + snoozeMinutes * 60 * 1000);

    const { results: updated } = await db
      .prepare(
        `UPDATE reminders
         SET next_eligible_at = ?, processing_token = NULL, processing_until = NULL
         WHERE id = ? AND created_by = ? AND enabled = 1 AND snooze_enabled = 1
           AND last_sent_at = ? AND next_eligible_at = ?
           AND (processing_until IS NULL OR processing_until <= ?)
         RETURNING id`,
      )
      .bind(
        snoozedUntil.toISOString(),
        reminderId,
        interaction.user.id,
        reminder.last_sent_at,
        reminder.next_eligible_at,
        new Date().toISOString(),
      )
      .all();

    if (!updated.length) {
      await say("That reminder has changed; use the latest reminder message to snooze it.");
      return;
    }

    await say(`⏰ Snoozed for ${snoozeMinutes} minutes, until <t:${Math.floor(
        snoozedUntil.getTime() / 1000,
      )}:t>.`);
  } catch (err) {
    console.error("Failed to snooze reminder:", err);
    // The failure may be the reply itself (e.g. an expired interaction), so don't let this throw.
    if (interaction.deferred) {
      await say("Something went wrong while snoozing that reminder.").catch(() => {});
    }
  }
}
