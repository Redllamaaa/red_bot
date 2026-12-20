import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} from "discord.js";
import { isAdmin, OWNER_ID } from "./utils/permissions.js";
import { clearMessages } from "./discord.js";
import { funCommands, runFunCommand } from "./commandRegistry.js";
import {
  handleRemindAdd,
  handleRemindList,
  handleRemindDelete,
  handleRemindEdit,
  handleRemindCommand,
} from "./reminderCommands.js";
import {
  handleBirthdaySet,
  handleBirthdayDelete,
  handleBirthdayList,
  handleBirthdayUpcoming,
} from "./birthdayCommands.js";
import { handleConfigCommand, handleTimezoneCommand } from "./settingsCommands.js";
import {
  handleReactionRolePost,
  handleReactionRoleAdd,
  handleReactionRoleRemove,
  handleReactionRoleList,
} from "./reactionRoles.js";
import { COLORS, EMBED_LIMITS } from "./utils/constants.js";
import { truncate } from "./utils/utils.js";
import { choose, eightBall, rollDice } from "./utilities.js";

export function createEmbed({ title, description, color = COLORS.DEFAULT, image }) {
  return {
    embeds: [
      {
        title: truncate(title, EMBED_LIMITS.TITLE),
        description: truncate(description, EMBED_LIMITS.DESCRIPTION),
        color,
        ...(image ? { image: { url: `attachment://${image.name}` } } : {}),
      },
    ],
  };
}

/**
 * Single source of truth for every slash command that follows the
 * "defer -> run -> reply with an embed" shape. Keyed by `commandName` for
 * commands with no subcommands, or `commandName:subcommand` for ones that
 * have them.
 *
 * Each entry:
 *   - title: string, or (interaction) => string
 *   - color: embed color on success (defaults to COLORS.DEFAULT)
 *   - ephemeral: whether the reply should be ephemeral, or (interaction) => boolean (defaults false)
 *   - permission: optional (interaction) => string | null — return an
 *     error message to deny, or null/undefined to allow. Runs before defer.
 *   - run: (interaction) => Promise<{ success } | { error }>
 *
 * Commands that don't fit this shape (buttons, modals, the reminder
 * wizard's `/remind menu`) are still special-cased above the dispatcher,
 * same as before — this table only covers the "one reply, one embed" case,
 * which is the vast majority of commands.
 */
export const COMMAND_TABLE = {
  clear: {
    title: "Messages Cleared",
    ephemeral: true,
    permission: (interaction) =>
      isAdmin(interaction) || interaction.user.id === OWNER_ID
        ? null
        : "You need Administrator permission to use this command.",
    run: async (interaction) => {
      const amount = interaction.options.getInteger("amount");
      const deletedCount = await clearMessages(interaction.channel, amount);
      return { success: `Deleted ${deletedCount} message(s).` };
    },
  },

  "remind:add": {
    title: "Reminder Set",
    ephemeral: (i) => i.options.getString("where") === "me",
    run: handleRemindAdd,
  },
  "remind:command": {
    title: "Recurring Command Reminder Set",
    run: handleRemindCommand,
  },
  "remind:list": {
    title: "Active Reminders",
    run: handleRemindList,
  },
  "remind:delete": {
    title: "Reminder Deleted",
    run: handleRemindDelete,
  },

  "remind:edit": {
    title: "Reminder Updated",
    run: handleRemindEdit,
  },

  "birthday:set": {
    title: "Birthday Set",
    run: handleBirthdaySet,
  },
  "birthday:delete": {
    title: "Birthday Deleted",
    run: handleBirthdayDelete,
  },
  "birthday:upcoming": {
    title: "Upcoming Birthdays",
    run: handleBirthdayUpcoming,
  },
  "birthday:list": {
    title: "Birthdays",
    run: handleBirthdayList,
  },

  "reactionrole:post": {
    title: "Reaction-Role Message Posted",
    ephemeral: true,
    run: handleReactionRolePost,
  },
  "reactionrole:add": {
    title: "Reaction Role Added",
    ephemeral: true,
    run: handleReactionRoleAdd,
  },
  "reactionrole:remove": {
    title: "Reaction Role Removed",
    ephemeral: true,
    run: handleReactionRoleRemove,
  },
  "reactionrole:list": {
    title: "Reaction Roles",
    ephemeral: true,
    run: handleReactionRoleList,
  },

  roll: {
    title: "Dice Roll",
    color: COLORS.FUN,
    run: (i) => rollDice(i.options.getString("dice") || undefined),
  },
  choose: {
    title: "Decision",
    color: COLORS.FUN,
    run: (i) => choose(i.options.getString("options")),
  },
  "8ball": {
    title: "Magic 8-Ball",
    color: COLORS.FUN,
    run: (i) => eightBall(i.options.getString("question")),
  },
};

// Subcommand groups that share one handler: `/<group> <sub>` -> handler(adapted, sub).
for (const [handler, group, subs] of [
  [handleTimezoneCommand, "timezone", [
    ["set", "Timezone Set", false],
    ["view", "Your Timezone", false],
    ["clear", "Timezone Cleared", false],
  ]],
  [handleConfigCommand, "config", [
    ["view", "Server Config", true],
    ["manager_role", "Manager Role", true],
    ["leave_channel", "Leave Channel", true],
    ["leave_message", "Leave Text", true],
    ["welcome", "Welcome Message", true],
  ]],
]) {
  for (const [sub, title, ephemeral] of subs) {
    COMMAND_TABLE[`${group}:${sub}`] = {
      title,
      ephemeral,
      run: handler,
    };
  }
}

// Fun commands (compliment, fortune, ...) all share one shape, so they're
// generated into the same table instead of hand-written one by one.
for (const [name, { title }] of Object.entries(funCommands)) {
  COMMAND_TABLE[name] = {
    title,
    color: COLORS.FUN,
    again: true,
    run: () => runFunCommand(name),
  };
}

function commandKeyFor(interaction) {
  // `/fun <kind>` and `/animals <kind>`: the kind is the COMMAND_TABLE key (so "Another one" buttons keep working).
  if (interaction.commandName === "fun" || interaction.commandName === "animals") {
    return interaction.options.getString("kind");
  }
  const sub = interaction.options.getSubcommand(false);
  return sub ? `${interaction.commandName}:${sub}` : interaction.commandName;
}

/**
 * Runs whatever COMMAND_TABLE entry matches this interaction. Returns
 * `true` if it found and handled an entry, `false` if the interaction
 * didn't match anything in the table (so the caller can decide what to do
 * with it, e.g. the reminder wizard menu).
 */
export async function dispatchCommand(interaction, key = commandKeyFor(interaction)) {
  const entry = COMMAND_TABLE[key];
  if (!entry) return false;

  if (entry.permission) {
    const denied = entry.permission(interaction);
    if (denied) {
      await interaction.reply({
        ...createEmbed({
          title: "Error",
          description: denied,
          color: COLORS.ERROR,
        }),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
  }

  const ephemeral =
    typeof entry.ephemeral === "function"
      ? entry.ephemeral(interaction)
      : entry.ephemeral;
  await interaction.deferReply(ephemeral ? { flags: MessageFlags.Ephemeral } : {});

  let result;
  try {
    result = await entry.run(interaction);
  } catch (err) {
    console.error(`${key} error:`, err);
    result = { error: `Something went wrong: ${err.message}` };
  }

  const isError = Boolean(result.error);
  const title =
    typeof entry.title === "function" ? entry.title(interaction) : entry.title;

  await interaction.editReply({
    ...(entry.again && !isError
      ? {
          components: [
            new ActionRowBuilder().addComponents(
              new ButtonBuilder()
                .setCustomId(`again:${key}`)
                .setLabel("Another one")
                .setStyle(ButtonStyle.Secondary),
            ),
          ],
        }
      : {}),
    ...(result.image ? { files: [result.image] } : {}),
    ...createEmbed({
      title: isError ? "Error" : title,
      description: result.success || result.error,
      color: isError ? COLORS.ERROR : entry.color || COLORS.DEFAULT,
      image: isError ? undefined : result.image,
    }),
  });

  return true;
}
