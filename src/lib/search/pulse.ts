import {
  discordAuthorStats,
  discordIndexStatus,
  isBotName,
  recentDiscordMessages,
  type DiscordHit,
} from "@/lib/discord-index/store";
import { TRADING_CHANNELS } from "./ask-helpers";
import { cleanDiscordText, parseWin } from "./pulse-parse";

export type PulseWin = { author: string; label: string; contract: string | null; channel: string; url: string; at: string };
export type PulseFeedItem = { id: string; author: string; channel: string; text: string; images: number; url: string; at: string };
export type PulseLeader = { name: string; posts: number };
export type NetworkPulse = {
  messages: number;
  channels: number;
  newest: string | null;
  leaders: PulseLeader[];
  wins: PulseWin[];
  feed: PulseFeedItem[];
};

const GUILD = process.env.DISCORD_GUILD_ID?.trim() || "1504001263795306587";
const url = (m: DiscordHit) => `https://discord.com/channels/${GUILD}/${m.channel_id}/${m.id}`;

let cache: { at: number; value: NetworkPulse } | null = null;
let inflight: Promise<NetworkPulse> | null = null;

async function build(): Promise<NetworkPulse> {
  const [status, leaders, trades, recent] = await Promise.all([
    discordIndexStatus(),
    discordAuthorStats(31, TRADING_CHANNELS).catch(() => []),
    recentDiscordMessages(7, 400, TRADING_CHANNELS).catch(() => [] as DiscordHit[]),
    recentDiscordMessages(3, 150).catch(() => [] as DiscordHit[]),
  ]);

  const wins = trades
    .filter((m) => !isBotName(m.author_name))
    .map((m) => ({
      m,
      w:
        parseWin(m.content) ??
        // Trades posted only as a P&L screenshot count once NETWORK has read the image.
        (m.image_pct != null && m.image_pct > 0 && m.image_pct <= 5000
          ? { label: `+${Math.round(m.image_pct * 10) / 10}%`, contract: null, score: m.image_pct }
          : null),
    }))
    .filter((x): x is { m: DiscordHit; w: NonNullable<ReturnType<typeof parseWin>> } => x.w !== null)
    .slice(0, 40)
    .sort((a, b) => b.w.score - a.w.score)
    .slice(0, 14)
    .map(({ m, w }) => ({ author: m.author_name, label: w.label, contract: w.contract, channel: m.channel_name, url: url(m), at: m.created_at }));

  const feed = recent
    .filter((m) => !isBotName(m.author_name))
    .map((m) => ({
      id: m.id,
      author: m.author_name,
      channel: m.channel_name,
      text: cleanDiscordText(m.content),
      images: m.attachment_count,
      url: url(m),
      at: m.created_at,
    }))
    .filter((f) => f.text || f.images > 0)
    .slice(0, 14);

  return {
    messages: status.messages,
    channels: status.channels,
    newest: status.newest,
    leaders: leaders.slice(0, 6).map((l) => ({ name: l.author_name, posts: l.posts })),
    wins,
    feed,
  };
}

/** Live stats for the NETWORK page, cached for a minute so page loads never hammer Postgres. */
export async function getNetworkPulse(): Promise<NetworkPulse> {
  if (cache && Date.now() - cache.at < 60_000) return cache.value;
  inflight ??= build()
    .then((value) => {
      cache = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
