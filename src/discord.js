import { runFunCommand } from "./commandRegistry.js";
import {
  COLORS,
  DEFAULT_WELCOME,
  DM_CHANNEL,
  EMBED_LIMITS,
} from "./utils/constants.js";
import { fillTemplate, truncate } from "./utils/utils.js";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";

/**
 * Sends a message (with optional embed + role ping) to a channel using discord.js.
 */
export async function sendReminderMessage(client, reminder, nonce) {
  const isDm = reminder.channel_id === DM_CHANNEL;
  const channel = isDm
    ? await client.users.fetch(reminder.created_by)
    : await client.channels.fetch(reminder.channel_id);
  if (!channel) {
    throw new Error(`Channel ${reminder.channel_id} not found.`);
  }

  let description = reminder.message;
  let image;
  if (reminder.command_name) {
    const result = await runFunCommand(reminder.command_name);
    description = result.success ?? result.error;
    image = result.image;
  }

  const hasRole = Boolean(reminder.ping_role_id);
  const isCommandReminder = Boolean(reminder.command_name);

  let content = "";
  let allowedMentions = { parse: [] };
  if (hasRole) {
    content = `<@&${reminder.ping_role_id}>`;
    allowedMentions = { roles: [reminder.ping_role_id] };
  } else if (!isCommandReminder && !isDm) {
    content = `<@${reminder.created_by}>`;
    allowedMentions = { users: [reminder.created_by] };
  }

  const components =
    reminder.snooze_enabled === 1
      ? [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId(
                `reminder:snooze:30m:${reminder.id}:${Date.parse(reminder.last_sent_at)}`,
              )
              .setLabel("Snooze 30 Minutes")
              .setStyle(ButtonStyle.Secondary),

            new ButtonBuilder()
              .setCustomId(
                `reminder:snooze:1h:${reminder.id}:${Date.parse(reminder.last_sent_at)}`,
              )
              .setLabel("Snooze 1 Hour")
              .setStyle(ButtonStyle.Secondary),
          ),
        ]
      : [];

  await channel.send({
    ...(nonce ? { nonce, enforceNonce: true } : {}),
    content,
    allowedMentions,
    ...(image ? { files: [image] } : {}),
    embeds: [
      {
        title: truncate(reminder.title, EMBED_LIMITS.TITLE),
        description: truncate(description, EMBED_LIMITS.DESCRIPTION),
        color: COLORS.REMINDER_SENT,
        ...(image ? { image: { url: `attachment://${image.name}` } } : {}),
        footer: {
          text:
            reminder.type === "once"
              ? "One-off reminder"
              : "Recurring reminder",
        },
      },
    ],
    components,
  });
}

async function textChannel(client, channelId, label) {
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased()) {
    throw new Error(
      `${label} channel ${channelId} is missing or not text-based`,
    );
  }
  return channel;
}

export async function sendBirthdayMessage(client, birthday) {
  const isDm = birthday.channel_id === DM_CHANNEL;
  const content = birthday.role_id
    ? `<@&${birthday.role_id}> 🎂 Happy birthday <@${birthday.user_id}>!`
    : `🎂 Happy birthday <@${birthday.user_id}>!`;

  if (!isDm) {
    const channel = await textChannel(client, birthday.channel_id, "Birthday");
    return channel.send({ content });
  }

  // DM birthday: DM the owner (from "dm:<userId>"), plus the optional server channel.
  // Only fail if every target failed, otherwise a retry would double-post the one that worked.
  const targets = [
    client.users.fetch(birthday.guild_id.split(":")[1]),
    birthday.extra_channel_id &&
      textChannel(client, birthday.extra_channel_id, "Birthday"),
  ].filter(Boolean);
  const results = await Promise.allSettled(
    targets.map(async (t) => (await t).send({ content })),
  );
  results
    .filter((r) => r.status === "rejected")
    .forEach((r) => console.error(`Birthday ${birthday.id}:`, r.reason?.message));
  if (results.every((r) => r.status === "rejected")) throw results[0].reason;
}

export async function clearMessages(channel, amount) {
  const deleted = await channel.bulkDelete(amount, true); // true = skip messages >14 days old
  return deleted.size;
}

export async function sendLeaveMessage(client, channelId, member, template) {
  const channel = await textChannel(client, channelId, "Leave");

  const displayName = member.user?.tag || member.user?.username || "Someone";
  const description = template
    ? fillTemplate(template, { name: displayName, server: member.guild?.name })
    : `So... **${displayName}** left the server, HOPE THEY ARE HAPPIED NOW!, farewell TwT.`;

  await channel.send({
    embeds: [
      {
        description: truncate(description, EMBED_LIMITS.DESCRIPTION),
        color: COLORS.DEFAULT,
      },
    ],
  });
}

export async function sendWelcomeMessage(client, channelId, member, template) {
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    throw new Error(
      `Welcome channel ${channelId} is missing or not text-based`,
    );
  }

  // Admin-written text: only the new member can be pinged, never @everyone/roles.
  await channel.send({
    content: truncate(
      fillTemplate(template || DEFAULT_WELCOME, {
        user: `<@${member.id}>`,
        name: member.user?.username || "friend",
        server: member.guild.name,
      }),
      2000,
    ),
    allowedMentions: { users: [member.id] },
  });
}
