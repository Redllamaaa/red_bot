import { commandRegistry, commandChoices } from "./src/commandRegistry.js";

// Human-friendly descriptions for each fun command.
const FUN_COMMAND_DESCRIPTIONS = {
  funfact: "Get a random fun fact",
  pizzaidea: "Get a random pizza prank-call idea",
  lifetruth: "Get a random life truth",
  fox: "Get a random fox picture",
  cat: "Get a random cat picture",
  birb: "Get a random birb picture",
  panda: "Get a random panda picture",
  red_panda: "Get a random red panda picture",
  raccoon: "Get a random raccoon picture",
  koala: "Get a random koala picture",
  kangaroo: "Get a random kangaroo picture",
  whale: "Get a random whale picture",
  dog: "Get a random dog picture",
  bird: "Get a random bird picture",
};

function buildCommands() {
  // One slash command per entry in commandRegistry.
  const funCommands = Object.keys(commandRegistry).map((name) => ({
    name,
    description: FUN_COMMAND_DESCRIPTIONS[name] || `Get a random ${name}`,
  }));

  return [
    ...funCommands,

    {
      name: "roll",
      description: "Roll dice, e.g. d20 or 3d6+2",
      options: [
        {
          type: 3,
          name: "dice",
          description: "NdM with optional +/- modifier (default d6)",
          required: false,
        },
      ],
    },
    {
      name: "choose",
      description: "Pick one option at random",
      options: [
        {
          type: 3,
          name: "options",
          description: "Options separated by commas, e.g. pizza, tacos",
          required: true,
        },
      ],
    },
    {
      name: "8ball",
      description: "Ask the magic 8-ball",
      options: [
        {
          type: 3,
          name: "question",
          description: "Your yes/no question",
          required: true,
        },
      ],
    },

    // Message context menu (right-click a message > Apps).
    { name: "Remind me about this", type: 3, contexts: [0] },

    {
      name: "config",
      description: "Server settings for the bot",
      default_member_permissions: "8", // Administrator
      contexts: [0],
      options: [
        { type: 1, name: "view", description: "Show the current settings" },
        {
          type: 1,
          name: "manager_role",
          description:
            "Role that can manage reminders, birthdays and reaction roles",
          options: [
            {
              type: 8, // ROLE
              name: "role",
              description: "Leave empty to clear",
              required: false,
            },
          ],
        },
        {
          type: 1,
          name: "leave_message",
          description: "Custom leave text ({name}, {server})",
          options: [
            {
              type: 3,
              name: "text",
              description: "Leave empty to reset to the default",
              required: false,
            },
          ],
        },
        {
          type: 1,
          name: "welcome",
          description: "Welcome new members ({user}, {name}, {server})",
          options: [
            {
              type: 7, // CHANNEL
              name: "channel",
              description: "Where to welcome them (leave empty to turn off)",
              required: false,
              channel_types: [0],
            },
            {
              type: 3,
              name: "message",
              description:
                "Welcome text (default: Welcome {user} to {server}!)",
              required: false,
            },
          ],
        },
      ],
    },

    {
      name: "remind",
      description: "Manage reminders",
      options: [
        {
          type: 1, // SUB_COMMAND
          name: "menu",
          description:
            "Open a guided menu to create a reminder step by step (good for new users)",
        },

        {
          type: 1, // SUB_COMMAND
          name: "once",
          description: "Set a one-off reminder",
          options: [
            {
              type: 3,
              name: "message",
              description: "Reminder text",
              required: true,
            },
            {
              type: 3,
              name: "time",
              description:
                "When to fire, e.g. 2026-08-14T15:00:00Z or tomorrow at 9pm",
              required: true,
            },
            {
              type: 5,
              name: "snooze",
              description: "Allow this reminder to be snoozed for 1 hour",
              required: false,
            },
            {
              type: 3,
              name: "title",
              description: "Embed title (default: Reminder)",
              required: false,
            },
            {
              type: 8,
              name: "role",
              description: "Role to ping (defaults to you if omitted)",
              required: false,
            },
          ],
        },

        {
          type: 1,
          name: "repeat",
          description: "Set a recurring reminder",
          options: [
            {
              type: 3,
              name: "message",
              description: "Reminder text",
              required: true,
            },
            {
              type: 3,
              name: "every",
              description:
                "Schedule, e.g. random (1-24h), every week, every friday at 20, or 3h",
              required: true,
            },
            {
              type: 3,
              name: "active",
              description: "Active hour window, e.g. 8-24 (blocks 12am-8am)",
              required: false,
            },
            {
              type: 5,
              name: "snooze",
              description: "Allow this reminder to be snoozed for 1 hour",
              required: false,
            },
            {
              type: 3,
              name: "title",
              description: "Embed title (default: Reminder)",
              required: false,
            },
            {
              type: 8,
              name: "role",
              description: "Role to ping (defaults to you if omitted)",
              required: false,
            },
          ],
        },

        {
          type: 1,
          name: "command",
          description: "Run a registered command on a repeating schedule",
          options: [
            {
              type: 3,
              name: "command",
              description: "Which command to run",
              required: true,
              choices: commandChoices,
            },
            {
              type: 3,
              name: "every",
              description:
                "Schedule, e.g. random (1-24h), every week, every friday at 20, or 3h",
              required: true,
            },
            {
              type: 3,
              name: "active",
              description: "Active hour window, e.g. 8-24 (blocks 12am-8am)",
              required: false,
            },
            {
              type: 3,
              name: "title",
              description: "Embed title (default: the command name)",
              required: false,
            },
            {
              type: 8,
              name: "role",
              description: "Role to ping (defaults to you if omitted)",
              required: false,
            },
          ],
        },

        {
          type: 1,
          name: "me",
          description: "Remind just you, by DM (give either time or every)",
          options: [
            {
              type: 3,
              name: "message",
              description: "Reminder text",
              required: true,
            },
            {
              type: 3,
              name: "time",
              description: "One-off: when, e.g. in 2 hours or tomorrow at 9pm",
              required: false,
            },
            {
              type: 3,
              name: "every",
              description: "Repeating: e.g. every 3 hours, every monday",
              required: false,
            },
            {
              type: 3,
              name: "title",
              description: "Optional title",
              required: false,
            },
          ],
        },

        {
          type: 1,
          name: "list",
          description: "List active reminders in this server",
        },

        {
          type: 1,
          name: "delete",
          description: "Delete a reminder by ID",
          options: [
            {
              type: 3,
              name: "id",
              description: "Reminder to delete",
              required: true,
              autocomplete: true,
            },
          ],
        },

        {
          type: 1,
          name: "edit",
          description: "Change a reminder's title or message",
          options: [
            {
              type: 3,
              name: "id",
              description: "Reminder to edit",
              required: true,
              autocomplete: true,
            },
            {
              type: 3,
              name: "title",
              description: "New title",
              required: false,
            },
            {
              type: 3,
              name: "message",
              description: "New message",
              required: false,
            },
          ],
        },
      ],
    },

    {
      name: "birthday",
      description: "Manage birthday reminders",
      options: [
        {
          type: 1, // SUB_COMMAND
          name: "set",
          description:
            "Set a birthday reminder (yours, or anyone's if you manage birthdays)",
          options: [
            {
              type: 3, // STRING
              name: "date",
              description: "Birthday as DD/MM (18/08) or a month name (18 Aug)",
              required: true,
            },
            {
              type: 7, // CHANNEL
              name: "channel",
              description:
                "Channel for the birthday message (default: this channel; DMs always use DM)",
              required: false,
              channel_types: [0], // GUILD_TEXT
            },
            {
              type: 6, // USER
              name: "user",
              description: "Whose birthday this is (defaults to you)",
              required: false,
            },
            {
              type: 8, // ROLE
              name: "role",
              description: "Role to mention with the birthday message",
              required: false,
            },
            {
              type: 3, // STRING
              name: "also_post_in",
              description:
                "DM use: channel ID (any server the bot is in) to also post the birthday in",
              required: false,
            },
          ],
        },

        {
          type: 1, // SUB_COMMAND
          name: "delete",
          description: "Delete a birthday reminder",
          options: [
            {
              type: 6, // USER
              name: "user",
              description:
                "Whose birthday reminder to delete (defaults to you)",
              required: false,
            },
          ],
        },

        {
          type: 1, // SUB_COMMAND
          name: "list",
          description: "List birthday reminders",
        },

        {
          type: 1, // SUB_COMMAND
          name: "upcoming",
          description: "Show the next few birthdays",
        },
      ],
    },

    {
      name: "timezone",
      description: "Manage your personal timezone for reminders",
      options: [
        {
          type: 1,
          name: "set",
          description: "Set your IANA timezone, e.g. America/New_York",
          options: [
            {
              type: 3,
              name: "timezone",
              description: "IANA timezone name, e.g. Europe/London",
              required: true,
            },
          ],
        },
        {
          type: 1,
          name: "view",
          description: "Show the timezone currently used for your reminders",
        },
        {
          type: 1,
          name: "clear",
          description:
            "Clear your saved timezone (falls back to a guess from your Discord locale)",
        },
      ],
    },

    {
      name: "reactionrole",
      description: "Set up self-assignable reaction roles",
      options: [
        {
          type: 1, // SUB_COMMAND
          name: "post",
          description: "Post a new reaction-role message",
          options: [
            {
              type: 3,
              name: "title",
              description: "Embed title, e.g. 'What age are you?'",
              required: true,
            },
            {
              type: 3,
              name: "description",
              description: "Embed body text (optional)",
              required: false,
            },
            {
              type: 7, // CHANNEL
              name: "channel",
              description: "Channel to post in (defaults to this channel)",
              required: false,
              channel_types: [0], // GUILD_TEXT
            },
          ],
        },
        {
          type: 1,
          name: "add",
          description: "Attach an emoji",
          options: [
            {
              type: 3,
              name: "message_id",
              description:
                "The reaction-role message's ID (from /reactionrole post)",
              required: true,
            },
            {
              type: 8,
              name: "role",
              description: "Role to give when someone reacts with this emoji",
              required: true,
            },
            {
              type: 3,
              name: "group",
              description:
                "Exclusive group name (optional) - e.g. 'age'. Reacting to one option in a group removes the others.",
              required: false,
            },
            {
              type: 3,
              name: "emoji",
              description: "Emoji to use, e.g. 🧒 or <:custom:12345>",
              required: false,
            },
          ],
        },
        {
          type: 1,
          name: "remove",
          description: "Remove an emoji -> role mapping from a message",
          options: [
            {
              type: 3,
              name: "message_id",
              description: "The reaction-role message's ID",
              required: true,
            },
            {
              type: 3,
              name: "emoji",
              description: "The emoji whose mapping should be removed",
              required: false,
            },
          ],
        },
        {
          type: 1,
          name: "list",
          description: "List the emoji -> role mappings on a message",
          options: [
            {
              type: 3,
              name: "message_id",
              description: "The reaction-role message's ID",
              required: true,
            },
          ],
        },
      ],
    },

    {
      name: "clear",
      description: "Bulk delete recent messages in this channel",
      options: [
        {
          type: 4, // INTEGER
          name: "amount",
          description: "Number of messages to delete (2-100)",
          required: true,
          min_value: 2,
          max_value: 100,
        },
      ],
    },

    {
      name: "leavemessage",
      description: "Configure where leave notifications are posted",
      default_member_permissions: "8", // Administrator
      options: [
        {
          type: 1,
          name: "set",
          description: "Set the channel for leave notifications",
          options: [
            {
              type: 7,
              name: "channel",
              description: "Channel to post leave notifications in",
              required: true,
              channel_types: [0],
            },
          ],
        },
        {
          type: 1,
          name: "view",
          description: "Show the current leave-notification channel",
        },
        { type: 1, name: "clear", description: "Disable leave notifications" },
      ],
    },
  ];
}

/**
 * Bulk-overwrites the application's global slash commands. Callable both
 * as a one-off CLI script (`npm run register`) and from index.js on every
 * boot, so command definitions never drift out of sync with the code.
 */
export async function registerCommands({ applicationId, token } = {}) {
  const APPLICATION_ID = applicationId || process.env.DISCORD_APPLICATION_ID;
  const TOKEN = token || process.env.DISCORD_TOKEN;

  if (!APPLICATION_ID || !TOKEN) {
    throw new Error(
      "Set DISCORD_APPLICATION_ID and DISCORD_TOKEN env vars first.",
    );
  }

  // Everything except server-admin commands is usable anywhere (servers, bot DMs,
  // other DMs/group DMs) and installable to a user account, not just a server.
  const SERVER_ONLY = ["config", "clear", "reactionrole", "leavemessage"];
  const commands = buildCommands().map((c) =>
    c.contexts || SERVER_ONLY.includes(c.name)
      ? c
      : { ...c, contexts: [0, 1, 2], integration_types: [0, 1] },
  );

  const res = await fetch(
    `https://discord.com/api/v10/applications/${APPLICATION_ID}/commands`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bot ${TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(commands),
    },
  );

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Command registration failed: ${res.status} ${body}`);
  }

  return commands.length;
}

// Still runnable directly: `node register-commands.js` / `npm run register`.
const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  try {
    const count = await registerCommands();
    console.log(
      `Commands registered successfully (${count} top-level commands).`,
    );
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
