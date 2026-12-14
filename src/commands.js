import { db } from "./db.js";
import { commandRegistry, runFunCommand } from "./commandRegistry.js";
import {
  isWithinActiveWindow,
  nextWindowStart,
  parseNaturalDateTime,
  parseNaturalSchedule,
} from "./scheduling.js";
import {
  DEFAULT_WELCOME,
  DM_CHANNEL,
  EMBED_LIMITS,
} from "./utils/constants.js";
import { truncate } from "./utils/utils.js";
import { checkPermission, getUserId, isAdmin } from "./utils/permissions.js";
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

/** Pulls named options out of a Discord interaction payload into a flat object. */
function optionMap(interaction) {
  const opts = interaction.data?.options || [];
  const map = {};

  for (const o of opts) {
    map[o.name] = o.value;
  }

  return map;
}

/** Parses "3h", "45m", "1d" style durations into minutes. */
function parseDuration(str) {
  const match =
    /^\s*(\d+)\s*(m|min|mins|h|hr|hrs|hour|hours|d|day|days)\s*$/i.exec(
      String(str || "").trim(),
    );
  if (!match) return null;
  const n = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (unit.startsWith("m")) return n;
  if (unit.startsWith("h")) return n * 60;
  if (unit.startsWith("d")) return n * 60 * 24;
  return null;
}

function parseActiveHours(str) {
  const parts = String(str || "").split("-");
  if (parts.length !== 2) return null;

  const [a, b] = parts.map((s) => s.trim());
  if (!a || !b) return null;

  const parseHour = (s) => {
    if (/^24$/.test(s)) return 24;
    if (!/^\d{1,2}\s*(am|pm)?$/i.test(s)) return null;

    let h = parseInt(s, 10);
    const isPM = /pm/i.test(s);
    const isAM = /am/i.test(s);
    if (isPM && h !== 12) h += 12;
    if (isAM && h === 12) h = 0;
    if (h < 0 || h > 24) return null;
    return h;
  };

  const start = parseHour(a);
  let end = parseHour(b);
  if (start === null || end === null) return null;

  if (end === 0 && start !== 0) end = 24;

  return { start, end };
}

function appendTimezoneHint(result, isExplicit, timezone) {
  if (isExplicit || !result?.success) return result;
  return {
    ...result,
    success: `${result.success}\n-# Guessed timezone **${timezone}** from your Discord locale — run \`/timezone set\` to set it precisely.`,
  };
}

function parseRepeatingScheduleOptions(opts) {
  const scheduleText = String(opts.every || "").trim();
  if (/^random$/i.test(scheduleText)) {
    let activeStart = null;
    let activeEnd = null;
    if (opts.active) {
      const parsed = parseActiveHours(opts.active);
      if (!parsed)
        return {
          error:
            "Couldn't parse the active-hours window. Try something like `8-24`, `8am-12am`, or `22-6`.",
        };
      activeStart = parsed.start;
      activeEnd = parsed.end;
    }
    return {
      scheduleText: "random",
      parsedSchedule: null,
      intervalMinutes: null,
      activeStart,
      activeEnd,
    };
  }
  const parsedSchedule = parseNaturalSchedule(scheduleText);
  const intervalMinutes =
    parsedSchedule && parsedSchedule.kind === "interval"
      ? parsedSchedule.intervalMinutes
      : parseDuration(scheduleText);

  if (!parsedSchedule && !intervalMinutes) {
    return {
      error:
        "Couldn't parse the schedule. Try something like `every week`, `first monday each month`, `every friday at 20`, `3h`, `45m`, or `1d`.",
    };
  }
  if (
    parsedSchedule?.kind === "interval" &&
    parsedSchedule.intervalMinutes <= 0
  ) {
    return { error: "Schedule interval must be greater than zero." };
  }

  let activeStart = null;
  let activeEnd = null;
  if (opts.active) {
    const parsed = parseActiveHours(opts.active);
    if (!parsed) {
      return {
        error:
          "Couldn't parse the active-hours window. Try something like `8-24`, `8am-12am`, or `22-6`.",
      };
    }
    activeStart = parsed.start;
    activeEnd = parsed.end;
  }

  return {
    scheduleText,
    parsedSchedule,
    intervalMinutes,
    activeStart,
    activeEnd,
  };
}

async function insertRepeatingReminder(
  { guildId, channelId, userId },
  schedule,
  payload,
) {
  const {
    scheduleText,
    parsedSchedule,
    intervalMinutes,
    activeStart,
    activeEnd,
  } = schedule;

  const title = truncate(payload.title, EMBED_LIMITS.TITLE);
  const message = truncate(payload.message ?? "", EMBED_LIMITS.DESCRIPTION);

  const id = crypto.randomUUID();
  const timezone = payload.timezone || "UTC";
  const now = new Date();

  const draftReminder = {
    active_hours_start: activeStart,
    active_hours_end: activeEnd,
    timezone,
    schedule_text:
      parsedSchedule || scheduleText === "random" ? scheduleText : null,
    interval_minutes: intervalMinutes,
  };
  const nextEligible = isWithinActiveWindow(draftReminder, now)
    ? now
    : nextWindowStart(draftReminder, now);

  await db
    .prepare(
      `INSERT INTO reminders
     (id, guild_id, channel_id, created_by, type, title, message, command_name, ping_role_id,
      interval_minutes, schedule_text, active_hours_start, active_hours_end, timezone, monthly_anchor_day,
      next_eligible_at, snooze_enabled, enabled)
     VALUES (?, ?, ?, ?, 'repeating', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    )
    .bind(
      id,
      guildId,
      channelId,
      userId,
      title,
      message,
      payload.commandName || null,
      payload.role || null,
      intervalMinutes,
      parsedSchedule || scheduleText === "random" ? scheduleText : null,
      activeStart,
      activeEnd,
      timezone,
      parsedSchedule?.kind === "monthlyInterval" ? now.getUTCDate() : null,
      nextEligible.toISOString(),
      payload.snoozeEnabled ? 1 : 0,
    )
    .run();

  const windowText =
    activeStart != null
      ? ` (active ${activeStart}:00-${activeEnd}:00 ${timezone})`
      : "";

  return { id, scheduleText, windowText };
}

export async function createOnceReminder({
  guildId,
  channelId,
  userId,
  message,
  time,
  title,
  role,
  snooze,
  timezone,
}) {
  const fireAt = parseNaturalDateTime(time, new Date(), timezone || "UTC");
  if (!fireAt) {
    return {
      error:
        "Couldn't parse that time. Try a date like `2026-08-14T15:00:00Z` or a natural phrase like `tomorrow at 9pm`.",
    };
  }

  const id = crypto.randomUUID();
  const finalTitle = truncate(title || "Reminder", EMBED_LIMITS.TITLE);
  const finalMessage = truncate(message, EMBED_LIMITS.DESCRIPTION);

  await db
    .prepare(
      `INSERT INTO reminders
      (id, guild_id, channel_id, created_by, type, title, message, ping_role_id,
      fire_at, next_eligible_at, snooze_enabled, enabled)
      VALUES (?, ?, ?, ?, 'once', ?, ?, ?, ?, ?, ?, 1)`,
    )
    .bind(
      id,
      guildId,
      channelId,
      userId,
      finalTitle,
      finalMessage,
      role || null,
      fireAt.toISOString(),
      fireAt.toISOString(),
      snooze ? 1 : 0,
    )
    .run();

  return {
    success: `One-off reminder set for <t:${Math.floor(fireAt.getTime() / 1000)}:F>.`,
  };
}

export async function createRepeatingReminder({
  guildId,
  channelId,
  userId,
  message,
  every,
  active,
  timezone,
  title,
  role,
  snooze,
}) {
  const schedule = parseRepeatingScheduleOptions({ every, active });
  if (schedule.error) return schedule;

  const { id, scheduleText, windowText } = await insertRepeatingReminder(
    { guildId, channelId, userId },
    schedule,
    {
      title: title || "Reminder",
      message,
      role,
      timezone,
      snoozeEnabled: snooze === true,
    },
  );

  return {
    success: `Repeating reminder set: ${scheduleText}${windowText}. ID: \`${id.slice(0, 8)}\``,
  };
}

export async function createCommandReminder({
  guildId,
  channelId,
  userId,
  commandName,
  every,
  active,
  timezone,
  title,
  role,
}) {
  if (!commandRegistry[commandName]) {
    return { error: `Unknown command \`${commandName}\`.` };
  }

  const schedule = parseRepeatingScheduleOptions({ every, active });
  if (schedule.error) return schedule;

  const { id, scheduleText, windowText } = await insertRepeatingReminder(
    { guildId, channelId, userId },
    schedule,
    {
      title: title || commandName,
      message: "", // message stays NOT NULL-safe; command_name drives the content instead
      commandName,
      role,
      timezone,
      snoozeEnabled: false,
    },
  );

  return {
    success: `Repeating command reminder set: \`${commandName}\` ${scheduleText}${windowText}. ID: \`${id.slice(0, 8)}\``,
  };
}

export async function handleRemindCommand(interaction) {
  const permissionError = interaction.guild_id && checkPermission(
    interaction,
    "MANAGE_REMINDERS",
    "You don't have permission to create repeating reminders.",
  );
  if (permissionError) return permissionError;

  const opts = optionMap(interaction);
  const userId = getUserId(interaction);
  const { timezone, isExplicit } = await resolveUserTimezone(
    userId,
    interaction.locale,
  );

  const result = await createCommandReminder({
    ...destination(interaction),
    userId,
    commandName: opts.command,
    every: opts.every,
    active: opts.active,
    timezone,
    title: opts.title,
    role: interaction.guild_id ? opts.role : null,
  });

  return appendTimezoneHint(result, isExplicit, timezone);
}

export async function handleRemindOnce(interaction) {
  const opts = optionMap(interaction);
  const userId = getUserId(interaction);
  const { timezone, isExplicit } = await resolveUserTimezone(
    userId,
    interaction.locale,
  );

  const result = await createOnceReminder({
    ...destination(interaction),
    userId,
    message: opts.message,
    time: opts.time,
    title: opts.title,
    role: interaction.guild_id ? opts.role : null,
    snooze: opts.snooze === true,
    timezone,
  });

  return appendTimezoneHint(result, isExplicit, timezone);
}

/** `/remind me`: a one-off (`time`) or repeating (`every`) reminder delivered to DMs. */
export async function handleRemindMe(interaction) {
  const opts = optionMap(interaction);
  if (Boolean(opts.time) === Boolean(opts.every)) {
    return { error: "Give either `time` (one-off) or `every` (repeating)." };
  }

  const userId = getUserId(interaction);
  const { timezone, isExplicit } = await resolveUserTimezone(
    userId,
    interaction.locale,
  );
  const base = {
    guildId: reminderScope(interaction.guild_id),
    channelId: DM_CHANNEL,
    userId,
    message: opts.message,
    title: opts.title,
    timezone,
  };
  const result = opts.time
    ? await createOnceReminder({ ...base, time: opts.time })
    : await createRepeatingReminder({ ...base, every: opts.every });

  return appendTimezoneHint(result, isExplicit, timezone);
}

export async function handleRemindRepeat(interaction) {
  const permissionError = interaction.guild_id && checkPermission(
    interaction,
    "MANAGE_REMINDERS",
    "You don't have permission to create repeating reminders.",
  );
  if (permissionError) return permissionError;

  const opts = optionMap(interaction);
  const userId = getUserId(interaction);
  const { timezone, isExplicit } = await resolveUserTimezone(
    userId,
    interaction.locale,
  );

  const result = await createRepeatingReminder({
    ...destination(interaction),
    userId,
    message: opts.message,
    every: opts.every,
    active: opts.active,
    timezone,
    title: opts.title,
    role: interaction.guild_id ? opts.role : null,
    snooze: opts.snooze === true,
  });

  return appendTimezoneHint(result, isExplicit, timezone);
}

export async function handleRemindList(interaction) {
  const { results } = await db
    .prepare(
      `SELECT id, created_by, channel_id, type, title, command_name, interval_minutes, schedule_text, fire_at, active_hours_start, active_hours_end, timezone
     FROM reminders WHERE guild_id = ? AND enabled = 1
       AND ${NOT_OTHERS_DM} ORDER BY rowid DESC LIMIT 20`,
    )
    .bind(reminderScope(interaction.guild_id), DM_CHANNEL, getUserId(interaction))
    .all();

  if (!results.length) return { success: "No active reminders here." };

  const lines = results.map((r) => {
    const dm = r.channel_id === DM_CHANNEL ? " 📩 DM" : "";
    if (r.type === "once") {
      const ts = Math.floor(Date.parse(r.fire_at) / 1000);
      return `\`${r.id.slice(0, 8)}\` **${r.title}** — <t:${ts}:F> (<t:${ts}:R>)${dm} · by <@${r.created_by}>`;
    }
    const schedule = r.schedule_text || `every ${r.interval_minutes}m`;
    const window =
      r.active_hours_start != null
        ? ` (active ${r.active_hours_start}:00-${r.active_hours_end}:00 ${r.timezone})`
        : "";
    const suffix = (r.command_name ? ` [runs \`${r.command_name}\`]` : "") + dm;
    return `\`${r.id.slice(0, 8)}\` **${r.title}** — ${schedule}${window}${suffix} · by <@${r.created_by}>`;
  });

  return { success: lines.join("\n") };
}

// In DMs there is no guild; DM reminders are stored under the "dm" scope.
const reminderScope = (guildId) => guildId ?? DM_CHANNEL;

// In a server: that server + the current channel. In a DM: the "dm" scope, delivered by DM.
const destination = (i) => ({
  guildId: reminderScope(i.guild_id),
  channelId: i.guild_id ? i.channel_id : DM_CHANNEL,
});

// DM birthdays are scoped per owner as "dm:<userId>"; discord.js DMs that owner on the day.
const birthdayScope = (i) => i.guild_id ?? `${DM_CHANNEL}:${getUserId(i)}`;

// Hides other people's DM reminders (bind DM_CHANNEL, then the caller's id).
const NOT_OTHERS_DM = "(channel_id != ? OR created_by = ?)";

/** Resolves an ID prefix to a reminder the caller may change: { reminder } or { error }. */
async function findManageableReminder(interaction, idPrefix, action) {
  const escapedPrefix = String(idPrefix || "").replace(/[\\%_]/g, "\\$&");

  const { results } = await db
    .prepare(
      `SELECT id, created_by FROM reminders WHERE guild_id = ? AND id LIKE ? ESCAPE '\\' AND enabled = 1
       AND ${NOT_OTHERS_DM}`,
    )
    .bind(
      reminderScope(interaction.guild_id),
      `${escapedPrefix}%`,
      DM_CHANNEL,
      getUserId(interaction),
    )
    .all();

  if (!results.length)
    return { error: `No active reminder found matching \`${idPrefix}\`.` };
  if (results.length > 1)
    return {
      error: `Multiple reminders match \`${idPrefix}\`, be more specific.`,
    };

  const reminder = results[0];
  if (
    reminder.created_by !== getUserId(interaction) &&
    checkPermission(interaction, "MANAGE_REMINDERS")
  ) {
    return { error: `You can only ${action} reminders you created.` };
  }
  return { reminder };
}

export async function handleRemindDelete(interaction) {
  const idPrefix = optionMap(interaction).id;
  const { reminder, error } = await findManageableReminder(
    interaction,
    idPrefix,
    "delete",
  );
  if (error) return { error };

  await db
    .prepare(`DELETE FROM reminders WHERE id = ?`)
    .bind(reminder.id)
    .run();

  return { success: `Reminder \`${idPrefix}\` deleted.` };
}

export async function handleRemindEdit(interaction) {
  const { id, title, message } = optionMap(interaction);
  if (!title && !message) {
    return { error: "Give a new `title` and/or `message`." };
  }
  const { reminder, error } = await findManageableReminder(
    interaction,
    id,
    "edit",
  );
  if (error) return { error };

  await db
    .prepare(
      `UPDATE reminders SET title = COALESCE(?, title), message = COALESCE(?, message) WHERE id = ?`,
    )
    .bind(
      title ? truncate(title, EMBED_LIMITS.TITLE) : null,
      message ? truncate(message, EMBED_LIMITS.DESCRIPTION) : null,
      reminder.id,
    )
    .run();

  return { success: `Reminder \`${id}\` updated.` };
}

/** Autocomplete choices for the reminder `id` option: matches ID prefix or title. */
export async function reminderIdChoices(guildId, typed, userId) {
  const like = `%${String(typed || "").replace(/[\\%_]/g, "\\$&")}%`;
  const { results } = await db
    .prepare(
      `SELECT id, title FROM reminders
       WHERE guild_id = ? AND enabled = 1 AND (id LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\')
       AND ${NOT_OTHERS_DM}
       ORDER BY rowid DESC LIMIT 25`,
    )
    .bind(reminderScope(guildId), like, like, DM_CHANNEL, userId)
    .all();
  return results.map((r) => ({
    name: truncate(`${r.title} (${r.id.slice(0, 8)})`, 100),
    value: r.id,
  }));
}

export async function handleTimezoneCommand(interaction) {
  const subcommand = interaction.data?.subcommand;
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

const MONTH_NAMES = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];

/** Accepts `18/08`, `18-08`, `18 Aug`, `Aug 18` (day first for numbers). */
export function parseBirthdayDate(input) {
  if (!input || typeof input !== "string") return null;
  const str = input.trim().toLowerCase();

  let day, month;
  let m = /^(\d{1,2})[/-](\d{1,2})$/.exec(str);
  if (m) {
    day = Number(m[1]);
    month = Number(m[2]);
  } else if ((m = /^(\d{1,2})\s+([a-z]{3,9})$/.exec(str))) {
    day = Number(m[1]);
    month = MONTH_NAMES.indexOf(m[2].slice(0, 3)) + 1;
  } else if ((m = /^([a-z]{3,9})\s+(\d{1,2})$/.exec(str))) {
    day = Number(m[2]);
    month = MONTH_NAMES.indexOf(m[1].slice(0, 3)) + 1;
  } else {
    return null;
  }

  if (month < 1 || month > 12) return null;
  const daysInMonth = new Date(Date.UTC(2000, month, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) return null;
  return { month, day };
}

function formatBirthdayDate(month, day) {
  return new Intl.DateTimeFormat("en-GB", {
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(2000, month - 1, day)));
}

/** Anyone may manage their own birthday; managing someone else's needs MANAGE_BIRTHDAYS. */
function birthdayPermissionError(interaction, targetUserId) {
  if (!interaction.guild_id || targetUserId === getUserId(interaction)) return null;
  return checkPermission(
    interaction,
    "MANAGE_BIRTHDAYS",
    "You can only manage your own birthday unless you're a birthday manager.",
  );
}

export async function handleBirthdaySet(interaction) {
  const opts = optionMap(interaction);
  const userId = opts.user || getUserId(interaction);
  const permissionError = birthdayPermissionError(interaction, userId);
  if (permissionError) return permissionError;

  const date = parseBirthdayDate(opts.date);

  if (!date) {
    return {
      error:
        "Invalid birthday date. Use `DD/MM` (e.g. `18/08`) or a month name (e.g. `18 Aug`).",
    };
  }

  const isDm = !interaction.guild_id;
  const guildId = birthdayScope(interaction);
  const channelId = isDm
    ? DM_CHANNEL
    : opts.channel || interaction.channel_id;
  const roleId = (!isDm && opts.role) || null;
  const extraChannelId = isDm ? opts.also_post_in?.trim() || null : null;
  if (extraChannelId && !/^\d{15,25}$/.test(extraChannelId)) {
    return { error: "`also_post_in` must be a numeric channel ID." };
  }

  if (!userId) {
    return {
      error: "A birthday user is required.",
    };
  }

  if (!channelId) {
    return {
      error: "A channel is required.",
    };
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO birthdays (
        id,
        guild_id,
        user_id,
        channel_id,
        month,
        day,
        role_id,
        extra_channel_id,
        enabled,
        last_sent_year,
        created_at,
        updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?)
      ON CONFLICT(guild_id, user_id)
      DO UPDATE SET
        channel_id = excluded.channel_id,
        month = excluded.month,
        day = excluded.day,
        role_id = excluded.role_id,
        extra_channel_id = excluded.extra_channel_id,
        enabled = 1,
        updated_at = excluded.updated_at`,
    )
    .bind(
      id,
      guildId,
      userId,
      channelId,
      date.month,
      date.day,
      roleId,
      extraChannelId,
      now,
      now,
    )
    .run();

  return {
    success: `Birthday reminder set for <@${userId}> on ${formatBirthdayDate(
      date.month,
      date.day,
    )}. It will be sent at **10:00 UTC**.`,
  };
}

export async function handleBirthdayDelete(interaction) {
  const opts = optionMap(interaction);
  const userId = opts.user || getUserId(interaction);
  const permissionError = birthdayPermissionError(interaction, userId);
  if (permissionError) return permissionError;

  const guildId = birthdayScope(interaction);

  const result = await db
    .prepare(
      `DELETE FROM birthdays
       WHERE guild_id = ?
         AND user_id = ?`,
    )
    .bind(guildId, userId)
    .run();

  if (!result.meta?.changes) {
    return {
      error: `No birthday reminder exists for <@${userId}>.`,
    };
  }

  return {
    success: `Birthday reminder deleted for <@${userId}>.`,
  };
}

export async function handleBirthdayList(interaction) {
  const { results } = await db
    .prepare(
      `SELECT *
       FROM birthdays
       WHERE guild_id = ?
         AND enabled = 1
       ORDER BY month ASC, day ASC`,
    )
    .bind(birthdayScope(interaction))
    .all();

  if (!results.length) {
    return {
      success: "There are no birthday reminders configured.",
    };
  }

  const lines = results.map((birthday) => {
    const date = formatBirthdayDate(birthday.month, birthday.day);

    return `🎂 **${date}** — <@${birthday.user_id}>`;
  });

  return {
    success: lines.join("\n"),
  };
}

export async function handleBirthdayUpcoming(interaction) {
  const { results } = await db
    .prepare(
      `SELECT user_id, month, day FROM birthdays WHERE guild_id = ? AND enabled = 1`,
    )
    .bind(birthdayScope(interaction))
    .all();
  if (!results.length) return { success: "No birthdays configured." };

  const today = new Date();
  const start = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate(),
  );
  const next = (b) => {
    let t = Date.UTC(today.getUTCFullYear(), b.month - 1, b.day);
    if (t < start) t = Date.UTC(today.getUTCFullYear() + 1, b.month - 1, b.day);
    return t;
  };
  const lines = results
    .map((b) => ({ b, t: next(b) }))
    .sort((x, y) => x.t - y.t)
    .slice(0, 5)
    .map(({ b, t }) => {
      const days = Math.round((t - start) / 86400000);
      const when =
        days === 0 ? "today 🎉" : days === 1 ? "tomorrow" : `in ${days} days`;
      return `🎂 **${formatBirthdayDate(b.month, b.day)}** — <@${b.user_id}> (${when})`;
    });
  return { success: lines.join("\n") };
}

export async function handleBirthdayCommand(interaction) {
  const subcommand = interaction.data?.subcommand;

  switch (subcommand) {
    case "set":
      return handleBirthdaySet(interaction);

    case "delete":
      return handleBirthdayDelete(interaction);

    case "list":
      return handleBirthdayList(interaction);

    case "upcoming":
      return handleBirthdayUpcoming(interaction);

    default:
      return {
        error: "Unknown birthday command.",
      };
  }
}

export async function handleLeaveMessageCommand(interaction) {
  if (!isAdmin(interaction)) {
    return { error: "You need Administrator permission to manage this." };
  }

  const subcommand = interaction.data?.subcommand;
  const guildId = interaction.guild_id;

  if (subcommand === "set") {
    const opts = optionMap(interaction);
    if (!opts.channel) return { error: "A channel is required." };
    await setLeaveChannel(guildId, opts.channel);
    return {
      success: `Leave messages will now be sent in <#${opts.channel}>.`,
    };
  }

  if (subcommand === "view") {
    const channelId = await getLeaveChannel(guildId);
    return channelId
      ? { success: `Leave messages are currently sent in <#${channelId}>.` }
      : { success: "No leave-message channel is configured." };
  }

  if (subcommand === "clear") {
    await clearLeaveChannel(guildId);
    return { success: "Leave messages are now disabled." };
  }

  return { error: "Unknown leavemessage command." };
}

/** `/config`: per-server manager role, leave text and welcome message (admins only). */
export async function handleConfigCommand(interaction) {
  if (!isAdmin(interaction)) {
    return { error: "You need Administrator permission to manage this." };
  }
  const guildId = interaction.guild_id;
  if (!guildId) {
    return { error: "This command can only be used inside a server." };
  }
  const opts = optionMap(interaction);

  switch (interaction.data?.subcommand) {
    case "view": {
      const c = guildConfigCache.get(guildId) || {};
      const leaveChannel = await getLeaveChannel(guildId);
      return {
        success: [
          `**Manager role:** ${c.manager_role_id ? `<@&${c.manager_role_id}>` : "none (env roles / admins only)"}`,
          `**Leave channel:** ${leaveChannel ? `<#${leaveChannel}>` : "off"} (set with \`/leavemessage\`)`,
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
