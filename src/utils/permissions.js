import { PermissionsBitField } from "discord.js";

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
  const roles = interaction.member?.roles?.cache;
  return roleIds.some((id) => id && roles?.has(id));
}

function getUserId(interaction) {
  return interaction.member?.user?.id || interaction.user?.id || null;
}

function isUser(interaction, userIds) {
  const userId = getUserId(interaction);
  return Boolean(userId) && userIds.includes(userId);
}

export function isAdmin(interaction) {
  return Boolean(
    interaction.member?.permissions?.has(PermissionsBitField.Flags.Administrator),
  );
}

export function checkPermission(interaction, permissionKey, message) {
  const permission = ROLE_PERMISSIONS[permissionKey] || {};

  const allowed =
    hasAnyRole(interaction, permission.roles || []) ||
    isUser(interaction, permission.users || []) ||
    (permission.allowAdmin && isAdmin(interaction));

  if (!allowed) {
    return {
      error: message || "You don't have permission to do that.",
    };
  }

  return null;
}
