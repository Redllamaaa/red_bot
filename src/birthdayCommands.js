import { db } from "./db.js";
import { DM_CHANNEL } from "./utils/constants.js";
import { truncate } from "./utils/utils.js";
import { checkPermission, getUserId } from "./utils/permissions.js";
import { optionMap } from "./utils/options.js";

// DM birthdays are scoped per owner as "dm:<userId>"; discord.js DMs that owner on the day.
const birthdayScope = (i) => i.guildId ?? `${DM_CHANNEL}:${getUserId(i)}`;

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
  if (!interaction.guildId || targetUserId === getUserId(interaction)) return null;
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

  const isDm = !interaction.guildId;
  const guildId = birthdayScope(interaction);
  const channelId = isDm
    ? DM_CHANNEL
    : opts.channel || interaction.channelId;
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
