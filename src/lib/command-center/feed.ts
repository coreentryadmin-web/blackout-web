import { dbQuery } from "@/lib/db";
import { ensureDiscordTables, isBotName } from "@/lib/discord-index/store";
import { cleanDiscordText } from "@/lib/search/pulse-parse";
import { ALERT_CHANNEL_IDS, COMMAND_CHANNELS, type CommandChannel } from "./channels";
import { outgoingFor, type OutgoingMessage } from "./outbox";
import { buildAlerts, type CommandAlert } from "./parse-alert";

const GUILD = process.env.DISCORD_GUILD_ID?.trim() || "1504001263795306587";
const ALERT_DAYS = 30;

type Row = { id: string; channel_id: string; author_name: string; content: string; at: Date | string; images: number };
export type CommandMessage = { id: string; author: string; bot: boolean; text: string; images: number; at: string; url: string };
export type CommandCenterFeed = {
  channels: readonly CommandChannel[];
  channel: CommandChannel;
  channelUrl: string;
  alerts: CommandAlert[];
  messages: CommandMessage[];
  /** This person's own messages still on their way to Discord, or that failed. */
  outgoing: OutgoingMessage[];
};

const COLS = `id, channel_id, author_name, content, created_at AS at, jsonb_array_length(attachments) AS images`;
const iso = (v: Date | string) => new Date(v).toISOString();

const TTL_MS = 10_000;
let alertCache: { at: number; value: Promise<CommandAlert[]> } | null = null;

async function loadAlerts(): Promise<CommandAlert[]> {
  const r = await dbQuery<Row>(
    `SELECT ${COLS} FROM discord_messages
      WHERE channel_id = ANY($1::text[]) AND created_at >= now() - ($2::int * interval '1 day')
        AND content ~* '\\m(bto|stc|opened|closed|auto-expired)\\M'
      ORDER BY created_at DESC LIMIT 300`,
    [ALERT_CHANNEL_IDS, ALERT_DAYS]
  );
  return buildAlerts(
    r.rows.map((m) => ({ id: m.id, channel_id: m.channel_id, author: m.author_name, bot: isBotName(m.author_name), content: m.content, at: iso(m.at) }))
  );
}

/** Shared for a few seconds so a room full of open tabs is one query, not one per tab. */
function alerts(): Promise<CommandAlert[]> {
  if (alertCache && Date.now() - alertCache.at < TTL_MS) return alertCache.value;
  const value = loadAlerts();
  alertCache = { at: Date.now(), value };
  value.catch(() => {
    if (alertCache?.value === value) alertCache = null;
  });
  return value;
}

/** `channel` must come from findCommandChannel, never straight from a request. */
export async function getCommandCenterFeed(channel: CommandChannel, userId: string): Promise<CommandCenterFeed> {
  await ensureDiscordTables();
  // Read before the messages: a message sent in between then shows twice for a moment, never zero times.
  const outgoing = await outgoingFor(userId, channel.id);
  const [a, m] = await Promise.all([
    alerts(),
    dbQuery<Row>(`SELECT ${COLS} FROM discord_messages WHERE channel_id = $1 ORDER BY created_at DESC LIMIT 60`, [channel.id]),
  ]);
  const base = `https://discord.com/channels/${GUILD}/${channel.id}`;
  return {
    channels: COMMAND_CHANNELS,
    channel,
    channelUrl: base,
    alerts: a,
    outgoing,
    messages: m.rows
      .map((r) => ({
        id: r.id,
        author: r.author_name,
        bot: isBotName(r.author_name),
        text: cleanDiscordText(r.content, 1200),
        images: r.images,
        at: iso(r.at),
        url: `${base}/${r.id}`,
      }))
      .filter((r) => r.text || r.images > 0)
      .reverse(),
  };
}
