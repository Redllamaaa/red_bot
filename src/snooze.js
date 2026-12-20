import { MessageFlags } from "discord.js";
import { db } from "./db.js";

/** Handles a `reminder:snooze:<30m|1h>:<id>:<sentAtMs>` button click. */
export async function handleSnoozeButton(interaction) {
  const [, , duration, reminderId, sentAt] = interaction.customId.split(":");
  const snoozeMinutes =
    duration === "30m" ? 30 : duration === "1h" ? 60 : null;

  if (!snoozeMinutes || !/^\d{13}$/.test(sentAt || "")) {
    await interaction.reply({
      content: "Invalid snooze duration.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  try {
    const { results } = await db
      .prepare(
        `SELECT id, created_by, last_sent_at, next_eligible_at, snooze_enabled, enabled FROM reminders WHERE id = ?`,
      )
      .bind(reminderId)
      .all();

    const reminder = results[0];

    if (!reminder) {
      await interaction.reply({
        content: "That reminder no longer exists.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    if (!reminder.enabled) {
      await interaction.reply({
        content: "That reminder is no longer active.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    if (Date.parse(reminder.last_sent_at) !== Number(sentAt)) {
      await interaction.reply({
        content:
          "That reminder has changed; use the latest reminder message to snooze it.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    if (reminder.created_by !== interaction.user.id) {
      await interaction.reply({
        content: "Only the person who created this reminder can snooze it.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    if (!reminder.snooze_enabled) {
      await interaction.reply({
        content: "Snoozing is disabled for this reminder.",
        flags: MessageFlags.Ephemeral,
      });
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
      await interaction.reply({
        content:
          "That reminder has changed; use the latest reminder message to snooze it.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.reply({
      content: `⏰ Snoozed for ${snoozeMinutes} minutes, until <t:${Math.floor(
        snoozedUntil.getTime() / 1000,
      )}:t>.`,
      flags: MessageFlags.Ephemeral,
    });
  } catch (err) {
    console.error("Failed to snooze reminder:", err);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({
        content: "Something went wrong while snoozing that reminder.",
        flags: MessageFlags.Ephemeral,
      });
    }
  }
}
