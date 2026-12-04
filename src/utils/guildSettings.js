import { db } from "../db.js";

export async function getLeaveChannel(guildId) {
  const { results } = await db
    .prepare(`SELECT leave_channel_id FROM guild_settings WHERE guild_id = ?`)
    .bind(guildId)
    .all();
  return results[0]?.leave_channel_id || null;
}

export async function setLeaveChannel(guildId, channelId) {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO guild_settings (guild_id, leave_channel_id, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(guild_id) DO UPDATE SET
         leave_channel_id = excluded.leave_channel_id,
         updated_at = excluded.updated_at`,
    )
    .bind(guildId, channelId, now)
    .run();
}

export async function clearLeaveChannel(guildId) {
  await db
    .prepare(
      `UPDATE guild_settings SET leave_channel_id = NULL, updated_at = ? WHERE guild_id = ?`,
    )
    .bind(new Date().toISOString(), guildId)
    .run();
}

// Per-server config. A separate table (created at boot) so no manual
// migration is needed; cached in memory so permission checks stay sync.
const CONFIG_COLUMNS = [
  "manager_role_id",
  "leave_message",
  "welcome_channel_id",
  "welcome_message",
];
export const guildConfigCache = new Map();

export function getGuildConfig(guildId) {
  return guildConfigCache.get(guildId);
}

export async function loadGuildConfigs() {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS guild_config (
        guild_id           TEXT PRIMARY KEY,
        manager_role_id    TEXT,
        leave_message      TEXT,
        welcome_channel_id TEXT,
        welcome_message    TEXT,
        updated_at         TEXT NOT NULL
      )`,
    )
    .run();
  const { results } = await db.prepare(`SELECT * FROM guild_config`).all();
  for (const row of results) guildConfigCache.set(row.guild_id, row);
}

/** Upserts the given config columns (null clears) and refreshes the cache. */
export async function setGuildConfig(guildId, patch) {
  const cols = Object.keys(patch);
  if (!cols.length || cols.some((c) => !CONFIG_COLUMNS.includes(c))) {
    throw new Error("Invalid guild config columns");
  }
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO guild_config (guild_id, ${cols.join(", ")}, updated_at)
       VALUES (?, ${cols.map(() => "?").join(", ")}, ?)
       ON CONFLICT(guild_id) DO UPDATE SET
         ${cols.map((c) => `${c} = excluded.${c}`).join(", ")},
         updated_at = excluded.updated_at`,
    )
    .bind(guildId, ...cols.map((c) => patch[c]), now)
    .run();
  guildConfigCache.set(guildId, {
    ...guildConfigCache.get(guildId),
    guild_id: guildId,
    ...patch,
  });
}
