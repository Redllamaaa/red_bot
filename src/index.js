import { createHash } from "node:crypto";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  GatewayIntentBits,
  MessageFlags,
  Partials,
} from "discord.js";
import { db } from "./db.js";
import { isAdmin, OWNER_ID } from "./utils/permissions.js";
import {
  sendReminderMessage,
  sendBirthdayMessage,
  sendLeaveMessage,
  sendWelcomeMessage,
  clearMessages,
} from "./discord.js";
import {
  isWithinActiveWindow,
  nextWindowStart,
  computeNextEligible,
} from "./scheduling.js";
import { commandRegistry, runFunCommand } from "./commandRegistry.js";
import {
  handleRemindOnce,
  handleRemindRepeat,
  handleRemindList,
  handleRemindDelete,
  handleRemindEdit,
  handleRemindMe,
  handleConfigCommand,
  reminderIdChoices,
  handleRemindCommand,
  handleBirthdayCommand,
  handleTimezoneCommand,
  handleLeaveMessageCommand,
} from "./commands.js";
import {
  sendReminderTypeMenu,
  handleWizardButton,
  handleWizardModalSubmit,
  handleWizardSelectMenu,
} from "./reminderWizard.js";
import {
  handleReactionRolePost,
  handleReactionRoleAdd,
  handleReactionRoleRemove,
  handleReactionRoleList,
  handleReactionRoleAddEvent,
  handleReactionRoleRemoveEvent,
} from "./reactionRoles.js";
import { COLORS, EMBED_LIMITS } from "./utils/constants.js";
import { truncate } from "./utils/utils.js";
import { birthdayOccursOn, processBirthday } from "./birthdayProcessing.js";
import { registerCommands } from "../register-commands.js";
import {
  getGuildConfig,
  getLeaveChannel,
  loadGuildConfigs,
} from "./utils/guildSettings.js";
import {
  CONTEXT_COMMAND_NAME,
  handleRemindModalSubmit,
  isRemindModal,
  showRemindModal,
} from "./contextRemind.js";
import { choose, eightBall, rollDice } from "./utilities.js";

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildMembers,
  ],
  partials: [Partials.Message, Partials.Reaction, Partials.User],
});

// Convert discord.js Interaction to match commands.js expected format.
function adaptInteraction(interaction, subcommandOverride) {
  const subOption = interaction.options.data[0];

  return {
    guild_id: interaction.guildId,
    channel_id: interaction.channelId,
    user: interaction.user,
    member: interaction.member,
    locale: interaction.locale,
    data: {
      subcommand: subcommandOverride ?? subOption?.name,
      options: subOption?.options || [],
    },
  };
}

function createEmbed({ title, description, color = COLORS.DEFAULT, image }) {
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
 *   - ephemeral: whether the reply should be ephemeral (defaults false)
 *   - permission: optional (interaction) => string | null — return an
 *     error message to deny, or null/undefined to allow. Runs before defer.
 *   - run: (interaction) => Promise<{ success } | { error }>
 *
 * Commands that don't fit this shape (buttons, modals, the reminder
 * wizard's `/remind menu`) are still special-cased above the dispatcher,
 * same as before — this table only covers the "one reply, one embed" case,
 * which is the vast majority of commands.
 */
const COMMAND_TABLE = {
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

  "remind:once": {
    title: "Reminder Set",
    run: (interaction) => handleRemindOnce(adaptInteraction(interaction)),
  },
  "remind:repeat": {
    title: "Repeating Reminder Set",
    run: (interaction) => handleRemindRepeat(adaptInteraction(interaction)),
  },
  "remind:command": {
    title: "Recurring Command Reminder Set",
    run: (interaction) => handleRemindCommand(adaptInteraction(interaction)),
  },
  "remind:list": {
    title: "Active Reminders",
    run: (interaction) => handleRemindList(adaptInteraction(interaction)),
  },
  "remind:delete": {
    title: "Reminder Deleted",
    run: (interaction) => handleRemindDelete(adaptInteraction(interaction)),
  },

  "remind:me": {
    title: "DM Reminder Set",
    ephemeral: true,
    run: (interaction) => handleRemindMe(adaptInteraction(interaction)),
  },
  "remind:edit": {
    title: "Reminder Updated",
    run: (interaction) => handleRemindEdit(adaptInteraction(interaction)),
  },

  "birthday:set": {
    title: "Birthday Set",
    run: (interaction) =>
      handleBirthdayCommand(adaptInteraction(interaction, "set")),
  },
  "birthday:delete": {
    title: "Birthday Deleted",
    run: (interaction) =>
      handleBirthdayCommand(adaptInteraction(interaction, "delete")),
  },
  "birthday:upcoming": {
    title: "Upcoming Birthdays",
    run: (interaction) =>
      handleBirthdayCommand(adaptInteraction(interaction, "upcoming")),
  },
  "birthday:list": {
    title: "Birthdays",
    run: (interaction) =>
      handleBirthdayCommand(adaptInteraction(interaction, "list")),
  },

  "timezone:set": {
    title: "Timezone Set",
    run: (interaction) =>
      handleTimezoneCommand(adaptInteraction(interaction, "set")),
  },
  "timezone:view": {
    title: "Your Timezone",
    run: (interaction) =>
      handleTimezoneCommand(adaptInteraction(interaction, "view")),
  },
  "timezone:clear": {
    title: "Timezone Cleared",
    run: (interaction) =>
      handleTimezoneCommand(adaptInteraction(interaction, "clear")),
  },

  "reactionrole:post": {
    title: "Reaction-Role Message Posted",
    ephemeral: true,
    run: (interaction) => handleReactionRolePost(interaction),
  },
  "reactionrole:add": {
    title: "Reaction Role Added",
    ephemeral: true,
    run: (interaction) => handleReactionRoleAdd(interaction),
  },
  "reactionrole:remove": {
    title: "Reaction Role Removed",
    ephemeral: true,
    run: (interaction) => handleReactionRoleRemove(interaction),
  },
  "reactionrole:list": {
    title: "Reaction Roles",
    ephemeral: true,
    run: (interaction) => handleReactionRoleList(interaction),
  },

  "config:view": {
    title: "Server Config",
    ephemeral: true,
    run: (interaction) =>
      handleConfigCommand(adaptInteraction(interaction, "view")),
  },
  "config:manager_role": {
    title: "Manager Role",
    ephemeral: true,
    run: (interaction) =>
      handleConfigCommand(adaptInteraction(interaction, "manager_role")),
  },
  "config:leave_message": {
    title: "Leave Text",
    ephemeral: true,
    run: (interaction) =>
      handleConfigCommand(adaptInteraction(interaction, "leave_message")),
  },
  "config:welcome": {
    title: "Welcome Message",
    ephemeral: true,
    run: (interaction) =>
      handleConfigCommand(adaptInteraction(interaction, "welcome")),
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

  "leavemessage:set": {
    title: "Leave Channel Set",
    ephemeral: true,
    run: (interaction) =>
      handleLeaveMessageCommand(adaptInteraction(interaction, "set")),
  },
  "leavemessage:view": {
    title: "Leave Channel",
    ephemeral: true,
    run: (interaction) =>
      handleLeaveMessageCommand(adaptInteraction(interaction, "view")),
  },
  "leavemessage:clear": {
    title: "Leave Messages Disabled",
    ephemeral: true,
    run: (interaction) =>
      handleLeaveMessageCommand(adaptInteraction(interaction, "clear")),
  },
};

// Fun commands (compliment, fortune, ...) all share one shape, so they're
// generated into the same table instead of hand-written one by one.
const FUN_COMMAND_TITLES = {
  compliment: "Compliment",
  fortune: "Fortune",
  funfact: "Fun Fact",
  pizzaidea: "Pizza Idea",
  lifetruth: "Life Truth",
  thought: "Thought",
  fox: "Random Fox Picture & Fact",
  cat: "Random Cat Picture & Fact",
  birb: "Random Birb Picture & Fact",
  panda: "Random Panda Picture & Fact",
  red_panda: "Random Red Panda Picture & Fact",
  raccoon: "Random Raccoon Picture & Fact",
  koala: "Random Koala Picture & Fact",
  kangaroo: "Random Kangaroo Picture & Fact",
  whale: "Random Whale Picture & Fact",
  dog: "Random Dog Picture & Fact",
  bird: "Random Bird Picture & Fact",
};
for (const name of Object.keys(commandRegistry)) {
  COMMAND_TABLE[name] = {
    title: FUN_COMMAND_TITLES[name] || name,
    color: COLORS.FUN,
    again: true,
    run: () => runFunCommand(name),
  };
}

function commandKeyFor(interaction) {
  const sub = interaction.options.getSubcommand(false);
  return sub ? `${interaction.commandName}:${sub}` : interaction.commandName;
}

/**
 * Runs whatever COMMAND_TABLE entry matches this interaction. Returns
 * `true` if it found and handled an entry, `false` if the interaction
 * didn't match anything in the table (so the caller can decide what to do
 * with it, e.g. the reminder wizard menu).
 */
async function dispatchCommand(interaction, key = commandKeyFor(interaction)) {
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

  await interaction.deferReply(
    entry.ephemeral ? { flags: MessageFlags.Ephemeral } : {},
  );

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

client.once("clientReady", async () => {
  console.log(`Logged in as ${client.user.tag}!`);

  try {
    const count = await registerCommands();
    console.log(`Slash commands refreshed (${count} top-level commands).`);
  } catch (err) {
    console.error("Failed to refresh slash commands on boot:", err.message);
  }

  try {
    await loadGuildConfigs();
  } catch (err) {
    console.error("Failed to load server config:", err.message);
  }

  scheduleNextReminderCheck(0);
});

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
      scheduleNextReminderCheck(60000);
    }
  }, delayMs);
}

client.on("interactionCreate", async (interaction) => {
  if (interaction.isAutocomplete()) {
    try {
      const { name, value } = interaction.options.getFocused(true);
      if (name === "id") {
        await interaction.respond(
          await reminderIdChoices(
            interaction.guildId,
            value,
            interaction.user.id,
          ),
        );
      }
    } catch (err) {
      console.error("Autocomplete error:", err.message);
    }
    return;
  }

  if (interaction.isButton()) {
    if (interaction.customId.startsWith("again:")) {
      const key = interaction.customId.slice(6);
      if (COMMAND_TABLE[key]?.again) {
        try {
          await dispatchCommand(interaction, key);
        } catch (err) {
          console.error("Another-one button error:", err);
        }
      }
      return;
    }

    if (interaction.customId.startsWith("rw:")) {
      try {
        await handleWizardButton(interaction);
      } catch (err) {
        console.error("Reminder wizard button error:", err);
      }
      return;
    }

    if (!interaction.customId.startsWith("reminder:snooze:")) {
      return;
    }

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

    return;
  }

  if (interaction.isModalSubmit()) {
    if (isRemindModal(interaction.customId)) {
      try {
        await handleRemindModalSubmit(interaction);
      } catch (err) {
        console.error("Remind-me modal error:", err);
      }
      return;
    }
    if (interaction.customId.startsWith("rw:modal:")) {
      try {
        await handleWizardModalSubmit(interaction);
      } catch (err) {
        console.error("Reminder wizard modal error:", err);
      }
    }
    return;
  }

  if (interaction.isStringSelectMenu() || interaction.isRoleSelectMenu()) {
    if (interaction.customId.startsWith("rw:")) {
      try {
        await handleWizardSelectMenu(interaction);
      } catch (err) {
        console.error("Reminder wizard select error:", err);
      }
    }
    return;
  }

  if (interaction.isMessageContextMenuCommand()) {
    if (interaction.commandName === CONTEXT_COMMAND_NAME) {
      try {
        await showRemindModal(interaction);
      } catch (err) {
        console.error("Context menu error:", err);
      }
    }
    return;
  }

  if (!interaction.isChatInputCommand()) return;

  try {
    // The guided reminder wizard replies with buttons, not a plain embed,
    // so it stays outside the table-driven dispatch.
    if (
      interaction.commandName === "remind" &&
      interaction.options.getSubcommand() === "menu"
    ) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        await sendReminderTypeMenu(interaction);
      } catch (err) {
        console.error("Reminder wizard menu error:", err);
        await interaction.editReply({
          ...createEmbed({
            title: "Error",
            description: "Couldn't open the reminder menu.",
            color: COLORS.ERROR,
          }),
        });
      }
      return;
    }

    const handled = await dispatchCommand(interaction);
    if (!handled) return; // unknown command, silently ignore
  } catch (err) {
    console.error("Unhandled interaction error:", err);

    try {
      const payload = createEmbed({
        title: "Error",
        description: "Something went wrong handling that command.",
        color: COLORS.ERROR,
      });

      if (interaction.deferred || interaction.replied) {
        await interaction.editReply(payload);
      } else {
        await interaction.reply(payload);
      }
    } catch (followUpErr) {
      console.error("Failed to notify user of error:", followUpErr);
    }
  }
});

// Reaction roles: adding a reaction may grant a role (and, for mutually
// exclusive groups, strip a conflicting one); removing a reaction always
// strips the matching role. Both handlers no-op instantly for reactions
// that aren't on a configured reaction-role message.
client.on("messageReactionAdd", async (reaction, user) => {
  try {
    await handleReactionRoleAddEvent(reaction, user);
  } catch (err) {
    console.error("Reaction role add error:", err);
  }
});

client.on("messageReactionRemove", async (reaction, user) => {
  try {
    await handleReactionRoleRemoveEvent(reaction, user);
  } catch (err) {
    console.error("Reaction role remove error:", err);
  }
});

client.on("guildMemberRemove", async (member) => {
  try {
    const channelId = await getLeaveChannel(member.guild.id);
    if (!channelId) return;
    await sendLeaveMessage(
      client,
      channelId,
      member,
      getGuildConfig(member.guild.id)?.leave_message,
    );
  } catch (err) {
    console.error("Failed to send leave message:", err.message);
  }
});

client.on("guildMemberAdd", async (member) => {
  const config = getGuildConfig(member.guild.id);
  if (!config?.welcome_channel_id || member.user.bot) return;
  try {
    await sendWelcomeMessage(
      client,
      config.welcome_channel_id,
      member,
      config.welcome_message,
    );
  } catch (err) {
    console.error("Failed to send welcome message:", err.message);
  }
});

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
        { ...reminder, last_sent_at: now.toISOString() },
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
      sql: `UPDATE reminders
            SET enabled = 0, processing_token = NULL, processing_until = NULL
            WHERE id = ? AND processing_token = ?`,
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

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
});

process.on("uncaughtException", (err) => {
  console.error("Uncaught exception:", err);
  process.exit(1); // docker's restart policy brings us back clean
});

client.login(process.env.DISCORD_TOKEN).catch((err) => {
  console.error("Failed to log in to Discord:", err.message);
  process.exit(1);
});
