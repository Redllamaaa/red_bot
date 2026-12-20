import {
  ActionRowBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import { createOnceReminder } from "./reminderCommands.js";
import { DM_CHANNEL } from "./utils/constants.js";
import { resolveUserTimezone } from "./utils/timezone.js";

export const CONTEXT_COMMAND_NAME = "Remind me about this";
const MODAL_PREFIX = "ctxremind";

const input = (id, label, style, required, placeholder) =>
  new ActionRowBuilder().addComponents(
    new TextInputBuilder()
      .setCustomId(id)
      .setLabel(label)
      .setStyle(style)
      .setRequired(required)
      .setPlaceholder(placeholder),
  );

/** Must be the first (and only) response: no DB reads before showModal. */
export async function showRemindModal(interaction) {
  const { channelId, id } = interaction.targetMessage;
  await interaction.showModal(
    new ModalBuilder()
      .setCustomId(`${MODAL_PREFIX}:${channelId}:${id}`)
      .setTitle("Remind me about this message")
      .addComponents(
        input(
          "time",
          "When?",
          TextInputStyle.Short,
          true,
          "e.g. in 2 hours, tomorrow at 9am",
        ),
        input(
          "note",
          "Note (optional)",
          TextInputStyle.Paragraph,
          false,
          "Why does this matter?",
        ),
      ),
  );
}

export const isRemindModal = (customId) =>
  customId.startsWith(`${MODAL_PREFIX}:`);

export async function handleRemindModalSubmit(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (!interaction.guildId) {
    return interaction.editReply({
      content: "This only works inside a server.",
    });
  }

  const [, channelId, messageId] = interaction.customId.split(":");
  const link = `https://discord.com/channels/${interaction.guildId}/${channelId}/${messageId}`;
  const note = interaction.fields.getTextInputValue("note").trim();
  const { timezone } = await resolveUserTimezone(
    interaction.user.id,
    interaction.locale,
  );

  const result = await createOnceReminder({
    guildId: interaction.guildId,
    channelId: DM_CHANNEL,
    userId: interaction.user.id,
    message: note ? `${note}\n${link}` : link,
    time: interaction.fields.getTextInputValue("time"),
    title: "Message reminder",
    timezone,
  });

  await interaction.editReply({
    content: result.success ? `${result.success}\nI'll DM you.` : result.error,
  });
}
