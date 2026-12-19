import { dbQuery } from "@/lib/db";
import { toOrTsQuery } from "./tsquery";

/**
 * Discord message store for the NETWORK Search Engine. Self-contained schema (created lazily)
 * so it never touches the main runMigrations body.
 */
let ensured: Promise<void> | null = null;

export function ensureDiscordTables(): Promise<void> {
  ensured ??= (async () => {
    await dbQuery(`
      CREATE TABLE IF NOT EXISTS discord_messages (
        id TEXT PRIMARY KEY,
        guild_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        channel_name TEXT NOT NULL,
        author_id TEXT NOT NULL,
        author_name TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMPTZ NOT NULL,
        edited_at TIMESTAMPTZ,
        search tsvector GENERATED ALWAYS AS (
          to_tsvector('english', regexp_replace(coalesce(author_name,'') || ' ' || coalesce(channel_name,'') || ' ' || coalesce(content,''), '[._/@#-]+', ' ', 'g'))
        ) STORED
      )`);
    await dbQuery(`CREATE INDEX IF NOT EXISTS discord_messages_search_idx ON discord_messages USING GIN (search)`);
    await dbQuery(`CREATE INDEX IF NOT EXISTS discord_messages_created_idx ON discord_messages (created_at DESC)`);
    await dbQuery(`
      CREATE TABLE IF NOT EXISTS discord_image_reads (
        message_id TEXT PRIMARY KEY,
        read JSONB,
        error TEXT,
        read_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
    await dbQuery(`CREATE INDEX IF NOT EXISTS discord_messages_channel_idx ON discord_messages (channel_id, created_at DESC)`);
    await dbQuery(`
      CREATE TABLE IF NOT EXISTS discord_channel_sync (
        channel_id TEXT PRIMARY KEY,
        channel_name TEXT NOT NULL,
        newest_id TEXT,
        oldest_id TEXT,
        backfill_done BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
  })().catch((e) => {
    ensured = null;
    throw e;
  });
  return ensured;
}

export type StoredDiscordMessage = {
  id: string;
  guild_id: string;
  channel_id: string;
  channel_name: string;
  author_id: string;
  author_name: string;
  content: string;
  attachments: { url: string; name: string; content_type?: string }[];
  created_at: string;
  edited_at: string | null;
};

export async function upsertDiscordMessages(rows: StoredDiscordMessage[]): Promise<void> {
  if (rows.length === 0) return;
  await ensureDiscordTables();
  const values: unknown[] = [];
  const tuples = rows.map((r, i) => {
    const b = i * 10;
    values.push(r.id, r.guild_id, r.channel_id, r.channel_name, r.author_id, r.author_name, r.content, JSON.stringify(r.attachments), r.created_at, r.edited_at);
    return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8}::jsonb,$${b + 9},$${b + 10})`;
  });
  await dbQuery(
    `INSERT INTO discord_messages (id,guild_id,channel_id,channel_name,author_id,author_name,content,attachments,created_at,edited_at)
     VALUES ${tuples.join(",")}
     ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content, attachments=EXCLUDED.attachments,
       edited_at=EXCLUDED.edited_at, channel_name=EXCLUDED.channel_name, author_name=EXCLUDED.author_name`,
    values
  );
}

export type ChannelSync = { channel_id: string; newest_id: string | null; oldest_id: string | null; backfill_done: boolean };

export async function getChannelSync(channelId: string): Promise<ChannelSync | null> {
  await ensureDiscordTables();
  const r = await dbQuery<ChannelSync>(
    `SELECT channel_id, newest_id, oldest_id, backfill_done FROM discord_channel_sync WHERE channel_id=$1`,
    [channelId]
  );
  return r.rows[0] ?? null;
}

export async function saveChannelSync(s: ChannelSync & { channel_name: string }): Promise<void> {
  await ensureDiscordTables();
  await dbQuery(
    `INSERT INTO discord_channel_sync (channel_id, channel_name, newest_id, oldest_id, backfill_done, updated_at)
     VALUES ($1,$2,$3,$4,$5,now())
     ON CONFLICT (channel_id) DO UPDATE SET channel_name=EXCLUDED.channel_name, newest_id=EXCLUDED.newest_id,
       oldest_id=EXCLUDED.oldest_id, backfill_done=EXCLUDED.backfill_done, updated_at=now()`,
    [s.channel_id, s.channel_name, s.newest_id, s.oldest_id, s.backfill_done]
  );
}

export type DiscordHit = Pick<StoredDiscordMessage, "id" | "channel_id" | "channel_name" | "author_name" | "content" | "created_at"> & {
  attachment_count: number;
  /** What the posted screenshot shows, when NETWORK has read it. */
  image_text: string | null;
  /** Gain/loss percent read off a P&L screenshot. */
  image_pct: number | null;
};

const HIT_COLS = `m.id, m.channel_id, m.channel_name, m.author_name, m.content, m.created_at,
  jsonb_array_length(m.attachments) AS attachment_count,
  r.read->>'summary' AS image_text,
  CASE WHEN jsonb_typeof(r.read->'percent') = 'number' THEN (r.read->>'percent')::float8 END AS image_pct`;
/** Bot and webhook accounts (BlackOut-News, BlackOut Thermal, BlackOut Alert Bot…), Postgres regex. */
export const BOT_NAME_PG = "(\\mbot\\M|^blackout)";
/** Same rule for JS-side filtering. */
export const isBotName = (name: string) => /\bbot\b|^blackout/i.test(name);

const HIT_FROM = `discord_messages m LEFT JOIN discord_image_reads r ON r.message_id = m.id`;

export async function searchDiscordMessages(q: string, limit = 60, sinceDays?: number): Promise<DiscordHit[]> {
  const tsq = toOrTsQuery(q);
  if (!tsq) return [];
  await ensureDiscordTables();
  const r = await dbQuery<DiscordHit>(
    `SELECT ${HIT_COLS}
       FROM ${HIT_FROM}
      WHERE m.search @@ to_tsquery('english', $1)
        AND ($3::int IS NULL OR m.created_at >= now() - ($3::int * interval '1 day'))
      ORDER BY ts_rank(m.search, to_tsquery('english', $1)) DESC, m.created_at DESC
      LIMIT $2`,
    [tsq, limit, sinceDays ?? null]
  );
  return r.rows;
}

export async function recentDiscordMessages(sinceDays: number, limit = 200, channelPattern?: string): Promise<DiscordHit[]> {
  await ensureDiscordTables();
  const r = await dbQuery<DiscordHit>(
    `SELECT ${HIT_COLS}
       FROM ${HIT_FROM}
      WHERE m.created_at >= now() - ($1::int * interval '1 day')
        AND ($3::text IS NULL OR m.channel_name ~* $3)
        AND (length(m.content) > 0 OR jsonb_array_length(m.attachments) > 0)
      ORDER BY m.created_at DESC
      LIMIT $2`,
    [sinceDays, limit, channelPattern ?? null]
  );
  return r.rows;
}

export type AuthorStat = { author_name: string; posts: number; with_images: number; shot_wins: number; shot_losses: number };

export async function discordAuthorStats(sinceDays: number, channelPattern: string): Promise<AuthorStat[]> {
  await ensureDiscordTables();
  // People post under slightly different display names ("Trade monkey", "TRADEMONKEY🐒"), so
  // group on letters/digits only and show the name they use most.
  const r = await dbQuery<AuthorStat>(
    `SELECT mode() WITHIN GROUP (ORDER BY m.author_name) AS author_name, count(*)::int AS posts,
            count(*) FILTER (WHERE jsonb_array_length(m.attachments) > 0)::int AS with_images,
            count(*) FILTER (WHERE r.read->>'outcome' = 'win')::int AS shot_wins,
            count(*) FILTER (WHERE r.read->>'outcome' = 'loss')::int AS shot_losses
       FROM ${HIT_FROM}
      WHERE m.created_at >= now() - ($1::int * interval '1 day') AND m.channel_name ~* $2
        AND m.author_name !~* $3
      GROUP BY coalesce(nullif(regexp_replace(lower(m.author_name), '[^a-z0-9]', '', 'g'), ''), m.author_name)
      ORDER BY posts DESC LIMIT 25`,
    [sinceDays, channelPattern, BOT_NAME_PG]
  );
  return r.rows;
}

export async function discordIndexStatus(): Promise<{ messages: number; channels: number; newest: string | null; oldest: string | null }> {
  await ensureDiscordTables();
  const r = await dbQuery<{ messages: number; channels: number; newest: string | null; oldest: string | null }>(
    `SELECT count(*)::int AS messages, count(DISTINCT channel_id)::int AS channels,
            max(created_at)::text AS newest, min(created_at)::text AS oldest FROM discord_messages`
  );
  return r.rows[0];
}
