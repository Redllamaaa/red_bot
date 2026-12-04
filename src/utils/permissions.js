import { PermissionsBitField } from "discord.js";
import { guildConfigCache } from "./guildSettings.js";

export const OWNER_ID = "661140312248549376";

export const ROLE_PERMISSIONS = {
  MANAGE_REMINDERS: {
    roles: [
      process.env.REMINDER_REPEAT_ROLE_ID,
      process.env.REMINDER_REPEAT_ROLE_ID_TOKU,
      process.env.REMINDER_MOD_ID_TOKU,
    ],
    users: [OWNER_ID],
    allowAdmin: true,
  },
  MANAGE_BIRTHDAYS: {
    roles: [
      process.env.REMINDER_REPEAT_ROLE_ID,
      process.env.REMINDER_MOD_ID_TOKU,
    ],
    users: [OWNER_ID],
    allowAdmin: true,
  },
  MANAGE_REACTION_ROLES: {
    roles: [process.env.REMINDER_REPEAT_ROLE_ID_TOKU],
    users: [OWNER_ID],
    allowAdmin: true,
  },
};

function hasAnyRole(interaction, roleIds) {
  // GuildMember has roles.cache; a raw API member has a plain id array.
  const roles = interaction.member?.roles;
  const has = (id) => roles?.cache?.has(id) ?? roles?.includes?.(id);
  return roleIds.some((id) => id && has(id));
}

export function getUserId(interaction) {
  return interaction.member?.user?.id || interaction.user?.id || null;
}

function isUser(interaction, userIds) {
  const userId = getUserId(interaction);
  return Boolean(userId) && userIds.includes(userId);
}

export function isAdmin(interaction) {
  // GuildMember has a PermissionsBitField; a raw API member has a bit string.
  const p = interaction.member?.permissions;
  return (
    p != null &&
    new PermissionsBitField(BigInt(p.bitfield ?? p)).has(
      PermissionsBitField.Flags.Administrator,
    )
  );
}

export function checkPermission(interaction, permissionKey, message) {
  const permission = ROLE_PERMISSIONS[permissionKey] || {};

  // Env-configured roles still work; a per-server manager role adds to them.
  const managerRole = guildConfigCache.get(
    interaction.guild_id ?? interaction.guildId,
  )?.manager_role_id;

  const allowed =
    hasAnyRole(interaction, [...(permission.roles || []), managerRole]) ||
    isUser(interaction, permission.users || []) ||
    (permission.allowAdmin && isAdmin(interaction));

  if (!allowed) {
    return {
      error: message || "You don't have permission to do that.",
    };
  }

  return null;
}
