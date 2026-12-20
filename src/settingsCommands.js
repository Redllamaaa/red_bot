import { DEFAULT_WELCOME } from "./utils/constants.js";
import { truncate } from "./utils/utils.js";
import { getUserId, isAdmin } from "./utils/permissions.js";
import {
  resolveUserTimezone,
  isValidTimezone,
  setStoredTimezone,
  clearStoredTimezone,
} from "./utils/timezone.js";
import {
  getLeaveChannel,
  setLeaveChannel,
  clearLeaveChannel,
  guildConfigCache,
  setGuildConfig,
} from "./utils/guildSettings.js";
import { optionMap } from "./utils/options.js";

export async function handleTimezoneCommand(interaction) {
  const subcommand = interaction.options.getSubcommand();
  const userId = getUserId(interaction);

  if (subcommand === "set") {
    const opts = optionMap(interaction);
    const tz = String(opts.timezone || "").trim();
    if (!isValidTimezone(tz)) {
      return {
        error: `\`${tz}\` isn't a recognized IANA timezone. Try something like \`America/New_York\` or \`Europe/London\`.`,
      };
    }
    await setStoredTimezone(userId, tz);
    return {
      success: `Your timezone is now set to **${tz}**. It'll be used for all your reminders.`,
    };
  }

  if (subcommand === "view") {
    const { timezone, isExplicit } = await resolveUserTimezone(
      userId,
      interaction.locale,
    );
    return {
      success: isExplicit
        ? `Your timezone is set to **${timezone}**.`
        : `You haven't set a timezone yet — currently guessing **${timezone}** from your Discord locale. Run \`/timezone set\` to set it precisely.`,
    };
  }

  if (subcommand === "clear") {
    await clearStoredTimezone(userId);
    return {
      success:
        "Your saved timezone was cleared. Reminders will fall back to a guess based on your Discord locale.",
    };
  }

  return { error: "Unknown timezone command." };
}

/** `/config`: per-server manager role, leave channel/text and welcome message (admins only). */
export async function handleConfigCommand(interaction) {
  if (!isAdmin(interaction)) {
    return { error: "You need Administrator permission to manage this." };
  }
  const guildId = interaction.guildId;
  if (!guildId) {
    return { error: "This command can only be used inside a server." };
  }
  const opts = optionMap(interaction);

  switch (interaction.options.getSubcommand()) {
    case "view": {
      const c = guildConfigCache.get(guildId) || {};
      const leaveChannel = await getLeaveChannel(guildId);
      return {
        success: [
          `**Manager role:** ${c.manager_role_id ? `<@&${c.manager_role_id}>` : "none (env roles / admins only)"}`,
          `**Leave channel:** ${leaveChannel ? `<#${leaveChannel}>` : "off"} (set with \`/config leave_channel\`)`,
          `**Leave text:** ${c.leave_message || "default"}`,
          `**Welcome channel:** ${c.welcome_channel_id ? `<#${c.welcome_channel_id}>` : "off"}`,
          `**Welcome text:** ${c.welcome_message || DEFAULT_WELCOME}`,
        ].join("\n"),
      };
    }

    case "manager_role":
      await setGuildConfig(guildId, { manager_role_id: opts.role || null });
      return {
        success: opts.role
          ? `<@&${opts.role}> can now manage reminders, birthdays and reaction roles.`
          : "Manager role cleared.",
      };

    case "leave_channel":
      if (opts.channel) await setLeaveChannel(guildId, opts.channel);
      else await clearLeaveChannel(guildId);
      return {
        success: opts.channel
          ? `Leave messages will now be sent in <#${opts.channel}>.`
          : "Leave messages are now disabled.",
      };

    case "leave_message":
      await setGuildConfig(guildId, {
        leave_message: opts.text ? truncate(opts.text, 500) : null,
      });
      return {
        success: opts.text
          ? "Leave text updated. Placeholders: `{name}`, `{server}`."
          : "Leave text reset to the default.",
      };

    case "welcome": {
      const patch = { welcome_channel_id: opts.channel || null };
      if (opts.message) patch.welcome_message = truncate(opts.message, 500);
      await setGuildConfig(guildId, patch);
      return {
        success: opts.channel
          ? `Welcome messages will be sent in <#${opts.channel}>. Placeholders: \`{user}\`, \`{name}\`, \`{server}\`.`
          : "Welcome messages are now disabled.",
      };
    }

    default:
      return { error: "Unknown config command." };
  }
}
