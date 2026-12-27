import { MessageFlags, Client, GatewayIntentBits, Partials } from "discord.js";
import { sendLeaveMessage, sendWelcomeMessage } from "./discord.js";
import { reminderIdChoices } from "./reminderCommands.js";
import {
  sendReminderTypeMenu,
  handleWizardButton,
  handleWizardModalSubmit,
  handleWizardSelectMenu,
} from "./reminderWizard.js";
import {
  handleReactionRoleAddEvent,
  handleReactionRoleRemoveEvent,
} from "./reactionRoles.js";
import { timezoneChoices } from "./utils/timezone.js";
import { COLORS } from "./utils/constants.js";
import { registerCommands } from "../register-commands.js";
import {
  guildConfigCache,
  getLeaveChannel,
  loadGuildConfigs,
} from "./utils/guildSettings.js";
import {
  CONTEXT_COMMAND_NAME,
  handleRemindModalSubmit,
  isRemindModal,
  showRemindModal,
} from "./contextRemind.js";
import {
  ensureStatusTables,
  installLogCapture,
  startHeartbeat,
} from "./botStatus.js";
import { COMMAND_TABLE, createEmbed, dispatchCommand } from "./dispatch.js";
import { handleSnoozeButton } from "./snooze.js";
import { startBackgroundJobs } from "./backgroundJobs.js";
import { installAlerts, reportCrash } from "./alerts.js";

installAlerts();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildMembers,
  ],
  partials: [Partials.Message, Partials.Reaction, Partials.User],
});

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

  try {
    await ensureStatusTables();
    installLogCapture();
    startHeartbeat(client);
  } catch (err) {
    console.error("Failed to start bot status reporting:", err.message);
  }

  startBackgroundJobs(client);
});

client.on("interactionCreate", async (interaction) => {
  if (interaction.isAutocomplete()) {
    try {
      const { name, value } = interaction.options.getFocused(true);
      if (name === "timezone") {
        await interaction.respond(timezoneChoices(value));
      } else if (name === "id") {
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

    if (interaction.customId.startsWith("reminder:snooze:")) {
      try {
        await handleSnoozeButton(interaction);
      } catch (err) {
        console.error("Snooze button error:", err);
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
    // 10062: the 3s ack window passed (lag/restart); nothing can be sent back.
    if (err?.code === 10062) {
      console.warn("Interaction expired before ack:", interaction.commandName);
      return;
    }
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
      guildConfigCache.get(member.guild.id)?.leave_message,
    );
  } catch (err) {
    console.error("Failed to send leave message:", err.message);
  }
});

client.on("guildMemberAdd", async (member) => {
  const config = guildConfigCache.get(member.guild.id);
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


process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
});

process.on("uncaughtException", async (err) => {
  await reportCrash("The bot crashed and is restarting", err);
  process.exit(1); // docker's restart policy brings us back clean
});

client.login(process.env.DISCORD_TOKEN).catch(async (err) => {
  await reportCrash("The bot can't log in to Discord", err);
  process.exit(1);
});
