import { ApplicationCommandOptionType as T } from "discord.js";
import { animalChoices, commandChoices, funChoices } from "./src/commandRegistry.js";

const opt =
  (type) =>
  (name, description, required = false, extra) => ({
    type,
    name,
    description,
    required,
    ...extra,
  });
const str = opt(T.String);
const int = opt(T.Integer);
const bool = opt(T.Boolean);
const user = opt(T.User);
const role = opt(T.Role);
const channel = opt(T.Channel);
const textChannel = (name, description, required) =>
  channel(name, description, required, { channel_types: [0] });
const sub = (name, description, options) => ({
  type: T.Subcommand,
  name,
  description,
  ...(options && { options }),
});

const SCHEDULE_HELP =
  "e.g. 3h, every week, every friday at 20, or random (1-24h)";
const every = str("every", SCHEDULE_HELP, true);
const active = str("active", "Active hour window, e.g. 8-24 (blocks 12am-8am)");
const snooze = bool("snooze", "Allow this reminder to be snoozed for 1 hour");
const pingRole = role("role", "Role to ping (defaults to you if omitted)");
const title = (fallback) => str("title", `Embed title (default: ${fallback})`);
const reminderText = str("message", "Reminder text", true);
const messageId = (description) => str("message_id", description, true);

function buildCommands() {
  return [
    {
      name: "fun",
      description: "Get something random: a fun fact, a fortune, a pizza idea…",
      options: [
        str("kind", "What do you want?", true, { choices: funChoices }),
      ],
    },
    {
      name: "animals",
      description: "Get a random animal picture and fact",
      options: [
        str("kind", "Which animal?", true, { choices: animalChoices }),
      ],
    },

    {
      name: "roll",
      description: "Roll dice, e.g. d20 or 3d6+2",
      options: [str("dice", "NdM with optional +/- modifier (default d6)")],
    },
    {
      name: "choose",
      description: "Pick one option at random",
      options: [
        str("options", "Options separated by commas, e.g. pizza, tacos", true),
      ],
    },
    {
      name: "8ball",
      description: "Ask the magic 8-ball",
      options: [str("question", "Your yes/no question", true)],
    },

    // Message context menu (right-click a message > Apps).
    { name: "Remind me about this", type: 3, contexts: [0] },

    {
      name: "config",
      description: "Server settings for the bot",
      default_member_permissions: "8", // Administrator
      contexts: [0],
      options: [
        sub("view", "Show the current settings"),
        sub(
          "manager_role",
          "Role that can manage reminders, birthdays and reaction roles",
          [role("role", "Leave empty to clear")],
        ),
        sub("leave_channel", "Where to announce members leaving", [
          textChannel("channel", "Leave empty to turn leave messages off"),
        ]),
        sub("leave_message", "Custom leave text ({name}, {server})", [
          str("text", "Leave empty to reset to the default"),
        ]),
        sub("welcome", "Welcome new members ({user}, {name}, {server})", [
          textChannel(
            "channel",
            "Where to welcome them (leave empty to turn off)",
          ),
          str("message", "Welcome text (default: Welcome {user} to {server}!)"),
        ]),
      ],
    },

    {
      name: "remind",
      description: "Manage reminders",
      options: [
        sub("menu", "Start here: guided step-by-step reminder setup"),
        sub("add", "Add a reminder: one-off or repeating, depending on `when`", [
          reminderText,
          str(
            "when",
            "One-off: in 2 hours, tomorrow at 9pm. Repeating: 3h, every friday at 20, random",
            true,
          ),
          str("where", "Where to send it (default: this channel)", false, {
            choices: [
              { name: "Just me (DM)", value: "me" },
              { name: "This channel", value: "here" },
            ],
          }),
          pingRole,
          title("Reminder"),
          snooze,
          active,
        ]),
        sub("command", "Run a registered command on a repeating schedule", [
          str("command", "Which command to run", true, {
            choices: commandChoices,
          }),
          every,
          active,
          title("the command name"),
          pingRole,
        ]),
        sub("list", "List your active reminders (this server, or your DM reminders in a DM)"),
        sub("delete", "Delete a reminder by ID", [
          str("id", "Reminder to delete", true, { autocomplete: true }),
        ]),
        sub("edit", "Change a reminder's title or message", [
          str("id", "Reminder to edit", true, { autocomplete: true }),
          str("title", "New title"),
          str("message", "New message"),
        ]),
      ],
    },

    {
      name: "birthday",
      description: "Manage birthday reminders",
      options: [
        sub(
          "set",
          "Set a birthday (yours, or anyone's if you manage birthdays)",
          [
            str(
              "date",
              "Birthday as DD/MM (18/08) or a month name (18 Aug)",
              true,
            ),
            textChannel(
              "channel",
              "Where to post it (default: this channel)",
            ),
            user("user", "Whose birthday this is (defaults to you)"),
            role("role", "Role to mention with the birthday message"),
            str(
              "also_post_in",
              "Only in DMs: ID of a server channel to also post in",
            ),
          ],
        ),
        sub("delete", "Delete a birthday reminder", [
          user("user", "Whose birthday reminder to delete (defaults to you)"),
        ]),
        sub("list", "List birthday reminders"),
        sub("upcoming", "Show the next few birthdays"),
      ],
    },

    {
      name: "timezone",
      description: "Manage your personal timezone for reminders",
      options: [
        sub("set", "Set your timezone, e.g. America/New_York", [
          str("timezone", "Start typing a city or region", true, { autocomplete: true }),
        ]),
        sub("view", "Show the timezone currently used for your reminders"),
        sub(
          "clear",
          "Clear your saved timezone (falls back to a guess from your Discord locale)",
        ),
      ],
    },

    {
      name: "reactionrole",
      description: "Set up self-assignable reaction roles",
      options: [
        sub("post", "Post a new reaction-role message", [
          str("title", "Embed title, e.g. 'What age are you?'", true),
          str("description", "Embed body text (optional)"),
          textChannel("channel", "Channel to post in (defaults to this channel)"),
        ]),
        sub("add", "Attach an emoji", [
          messageId("The reaction-role message's ID (from /reactionrole post)"),
          role("role", "Role to give when someone reacts with this emoji", true),
          str(
            "group",
            "Optional group, e.g. 'age': picking one emoji in a group removes the others",
          ),
          str("emoji", "Emoji to use, e.g. 🧒 or <:custom:12345>"),
        ]),
        sub("remove", "Remove an emoji -> role mapping from a message", [
          messageId("The reaction-role message's ID"),
          str("emoji", "The emoji whose mapping should be removed"),
        ]),
        sub("list", "List the emoji -> role mappings on a message", [
          messageId("The reaction-role message's ID"),
        ]),
      ],
    },

    {
      name: "clear",
      description: "Bulk delete recent messages in this channel",
      options: [
        int("amount", "Number of messages to delete (2-100)", true, {
          min_value: 2,
          max_value: 100,
        }),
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
  const SERVER_ONLY = ["config", "clear", "reactionrole"];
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
