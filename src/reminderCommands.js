import { db } from "./db.js";
import { commandRegistry } from "./commandRegistry.js";
import {
  isWithinActiveWindow,
  nextWindowStart,
  parseNaturalDateTime,
  parseNaturalSchedule,
} from "./scheduling.js";
import { DM_CHANNEL, EMBED_LIMITS } from "./utils/constants.js";
import { truncate } from "./utils/utils.js";
import { checkPermission, getUserId } from "./utils/permissions.js";
import { resolveUserTimezone } from "./utils/timezone.js";
import { optionMap } from "./utils/options.js";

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

/** Resolves the caller's timezone, runs `fn`, and nudges guessed-timezone users toward `/timezone set`. */
async function withTimezone(interaction, fn) {
  const userId = getUserId(interaction);
  const { timezone, isExplicit } = await resolveUserTimezone(
    userId,
    interaction.locale,
  );
  const result = await fn({ userId, timezone });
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
  const permissionError = interaction.guildId && checkPermission(
    interaction,
    "MANAGE_REMINDERS",
    "You don't have permission to create repeating reminders.",
  );
  if (permissionError) return permissionError;

  const opts = optionMap(interaction);
  return withTimezone(interaction, ({ userId, timezone }) =>
    createCommandReminder({
    ...destination(interaction),
    userId,
    commandName: opts.command,
    every: opts.every,
    active: opts.active,
    timezone,
    title: opts.title,
    role: interaction.guildId ? opts.role : null,
  }),
  );
}

/** True if `when` is a recurring schedule ("every friday at 20", "3h", "random"), false for a one-off time. */
const isRepeatingWhen = (when) =>
  /^\s*random\s*$/i.test(when) ||
  Boolean(parseNaturalSchedule(when) || parseDuration(when));

/** `/remind add`: one command for one-off and repeating reminders; `when` decides which. */
export async function handleRemindAdd(interaction) {
  const opts = optionMap(interaction);
  const repeating = isRepeatingWhen(opts.when);
  const toMe = opts.where === "me";

  if (repeating && !toMe && interaction.guildId) {
    const denied = checkPermission(
      interaction,
      "MANAGE_REMINDERS",
      "Repeating reminders in a channel need the reminder-manager role. Set `where` to Just me (DM) for a personal one.",
    );
    if (denied) return denied;
  }
  if (!repeating && opts.active) {
    return { error: "`active` only applies to repeating reminders." };
  }

  return withTimezone(interaction, async ({ userId, timezone }) => {
    if (!repeating && !parseNaturalDateTime(opts.when, new Date(), timezone)) {
      return {
        error:
          "Couldn't understand `when`. One-off: `in 2 hours`, `tomorrow at 9pm`. Repeating: `3h`, `every friday at 20`, `random`.",
      };
    }
    const base = {
      ...(toMe
        ? { guildId: reminderScope(interaction.guildId), channelId: DM_CHANNEL }
        : destination(interaction)),
      userId,
      message: opts.message,
      title: opts.title,
      role: interaction.guildId && !toMe ? opts.role : null,
      snooze: opts.snooze === true,
      timezone,
    };
    return repeating
      ? createRepeatingReminder({ ...base, every: opts.when, active: opts.active })
      : createOnceReminder({ ...base, time: opts.when });
  });
}

export async function handleRemindList(interaction) {
  const visible = visibleTo(interaction.guildId, getUserId(interaction));
  const { results } = await db
    .prepare(
      `SELECT id, created_by, channel_id, type, title, command_name, interval_minutes, schedule_text, fire_at, active_hours_start, active_hours_end, timezone
     FROM reminders WHERE enabled = 1 AND ${visible.sql} ORDER BY rowid DESC LIMIT 20`,
    )
    .bind(...visible.params)
    .all();

  if (!results.length) return { success: "No active reminders found." };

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
  guildId: reminderScope(i.guildId),
  channelId: i.guildId ? i.channelId : DM_CHANNEL,
});

// Which reminders the caller can see. In a server: that server's, minus other people's DM
// reminders. In a DM: all of the caller's own DM reminders, including ones made from servers.
const visibleTo = (guildId, userId) =>
  guildId
    ? {
        sql: "guild_id = ? AND (channel_id != ? OR created_by = ?)",
        params: [guildId, DM_CHANNEL, userId],
      }
    : { sql: "channel_id = ? AND created_by = ?", params: [DM_CHANNEL, userId] };

/** Resolves an ID prefix to a reminder the caller may change: { reminder } or { error }. */
async function findManageableReminder(interaction, idPrefix, action) {
  const escapedPrefix = String(idPrefix || "").replace(/[\\%_]/g, "\\$&");

  const visible = visibleTo(interaction.guildId, getUserId(interaction));
  const { results } = await db
    .prepare(
      `SELECT id, created_by FROM reminders WHERE id LIKE ? ESCAPE '\\' AND enabled = 1
       AND ${visible.sql}`,
    )
    .bind(`${escapedPrefix}%`, ...visible.params)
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
  const visible = visibleTo(guildId, userId);
  const { results } = await db
    .prepare(
      `SELECT id, title FROM reminders
       WHERE enabled = 1 AND (id LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\')
       AND ${visible.sql}
       ORDER BY rowid DESC LIMIT 25`,
    )
    .bind(like, like, ...visible.params)
    .all();
  return results.map((r) => ({
    name: truncate(`${r.title} (${r.id.slice(0, 8)})`, 100),
    value: r.id,
  }));
}
