import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { format } from "node:util";
import { db as defaultDb } from "./db.js";

export const HEARTBEAT_MS = 60_000;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_LOG_LEN = 1000;
const MAX_LOG_ROWS = 1000;

const TABLES = [
  `CREATE TABLE IF NOT EXISTS bot_status (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    last_seen_at TEXT NOT NULL,
    started_at TEXT NOT NULL,
    version TEXT,
    guilds_json TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bot_heartbeats (ts TEXT PRIMARY KEY)`,
  `CREATE TABLE IF NOT EXISTS bot_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    level TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_bot_logs_created ON bot_logs (created_at)`,
  `CREATE TABLE IF NOT EXISTS bot_names (
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    guild_id TEXT,
    PRIMARY KEY (kind, id)
  )`,
];

export async function ensureStatusTables(db = defaultDb) {
  for (const sql of TABLES) await db.prepare(sql).run();
  // Tables created before guild_id existed. Checked first because db.js retries
  // a failing ALTER and would delay every boot.
  const { results } = await db.prepare(`PRAGMA table_info(bot_names)`).all();
  if (!results.some((c) => c.name === "guild_id")) {
    await db.prepare(`ALTER TABLE bot_names ADD COLUMN guild_id TEXT`).run();
  }
}

export function readVersion() {
  try {
    const pkg = new URL("../package.json", import.meta.url);
    return JSON.parse(readFileSync(pkg, "utf8")).version ?? null;
  } catch {
    return null;
  }
}

/** One heartbeat: upsert status, record the beat, prune rows past retention. */
export async function writeHeartbeat(
  db,
  { guilds, startedAt, version, now = new Date() },
) {
  const ts = now.toISOString();
  const cutoff = new Date(now.getTime() - RETENTION_MS).toISOString();

  await db
    .prepare(
      `INSERT INTO bot_status (id, last_seen_at, started_at, version, guilds_json)
       VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         last_seen_at = excluded.last_seen_at,
         started_at = excluded.started_at,
         version = excluded.version,
         guilds_json = excluded.guilds_json`,
    )
    .bind(ts, startedAt, version, JSON.stringify(guilds))
    .run();
  await db
    .prepare(`INSERT OR REPLACE INTO bot_heartbeats (ts) VALUES (?)`)
    .bind(ts)
    .run();
  await db.prepare(`DELETE FROM bot_heartbeats WHERE ts < ?`).bind(cutoff).run();
  await db
    .prepare(
      `DELETE FROM bot_logs
       WHERE created_at < ? OR id <= (SELECT MAX(id) FROM bot_logs) - ?`,
    )
    .bind(cutoff, MAX_LOG_ROWS)
    .run();
}

const NAMES_MS = 10 * 60_000;
const NAMES_CHUNK = 50;

/**
 * Snapshot display names for the dashboard: servers, channels and roles from
 * the cache, plus users the bot has data for. Rows are upserted, never
 * deleted, so a removed channel keeps its last known name.
 */
export async function syncNames(client, db = defaultDb) {
  const rows = [];
  for (const g of client.guilds.cache.values()) {
    rows.push(["guild", g.id, g.name, g.id]);
    for (const c of g.channels.cache.values()) rows.push(["channel", c.id, c.name, g.id]);
    for (const r of g.roles.cache.values()) rows.push(["role", r.id, r.name, g.id]);
  }

  const { results } = await db
    .prepare(
      `SELECT user_id AS id FROM birthdays UNION
       SELECT user_id FROM user_settings UNION
       SELECT created_by FROM reminders`,
    )
    .all();
  for (const { id } of results) {
    const user = await client.users.fetch(id).catch(() => null);
    if (user) rows.push(["user", id, user.globalName ?? user.username, null]);
  }

  const sql = `INSERT OR REPLACE INTO bot_names (kind, id, name, guild_id) VALUES (?, ?, ?, ?)`;
  for (let i = 0; i < rows.length; i += NAMES_CHUNK) {
    await db.batch(rows.slice(i, i + NAMES_CHUNK).map((params) => ({ sql, params })));
  }
}

// Dead man's switch: only successful beats ping, so healthchecks.io's grace
// period absorbs one-off D1 errors before alerting.
function pingHealthcheck() {
  const url = process.env.HEALTHCHECK_URL;
  if (url) fetch(url, { signal: AbortSignal.timeout(10_000) }).catch(() => {});
}

export function startHeartbeat(client, db = defaultDb) {
  const startedAt = new Date().toISOString();
  const version = readVersion();
  let inFlight = false;

  const beat = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      await writeHeartbeat(db, {
        guilds: client.guilds.cache.map((g) => ({ id: g.id, name: g.name })),
        startedAt,
        version,
      });
      pingHealthcheck();
    } catch (err) {
      console.warn("Heartbeat failed:", err.message);
    } finally {
      inFlight = false;
    }
  };

  const names = () =>
    syncNames(client, db).catch((err) => console.warn("Name sync failed:", err.message));

  beat();
  names();
  setInterval(names, NAMES_MS);
  return setInterval(beat, HEARTBEAT_MS);
}

// Marks the async context of a log insert so its own warnings (e.g. D1 retry
// notices) are not captured again, which would loop.
const insideCapture = new AsyncLocalStorage();

/** Mirror console.error / console.warn into bot_logs. Never throws. */
export function installLogCapture(db = defaultDb, target = console) {
  for (const level of ["error", "warn"]) {
    const original = target[level].bind(target);
    target[level] = (...args) => {
      original(...args);
      if (insideCapture.getStore()) return;
      insideCapture.run(true, () => {
        try {
          const message = format(...args).slice(0, MAX_LOG_LEN);
          db.prepare(
            `INSERT INTO bot_logs (level, message, created_at) VALUES (?, ?, ?)`,
          )
            .bind(level, message, new Date().toISOString())
            .run()
            .catch(() => {});
        } catch {
          // Logging must never break the bot.
        }
      });
    };
  }
}
