import { readScreenshots } from "./screenshot-reads";
import {
  getChannelSync,
  saveChannelSync,
  upsertDiscordMessages,
  type StoredDiscordMessage,
} from "./store";

/**
 * Pulls the BLACKOUT Discord server into Postgres for the NETWORK Search Engine.
 * REST polling (no gateway): every POLL_MS, read new messages per channel, then walk a few pages
 * further back on channels whose history isn't fully imported yet. Runs on the ingest worker only.
 */
const API = "https://discord.com/api/v10";
const POLL_MS = 60_000;
const BACKFILL_PAGES_PER_CYCLE = 5;
const NEW_PAGES_PER_CYCLE = 10;
const DEFAULT_GUILD_ID = "1504001263795306587";

type RawAuthor = { id: string; username: string; global_name?: string | null; bot?: boolean; avatar?: string | null };
export type RawMessage = {
  id: string;
  channel_id: string;
  author: RawAuthor;
  /** Set when a webhook posted it: many names can share one author id. */
  webhook_id?: string;
  content: string;
  timestamp: string;
  edited_timestamp: string | null;
  attachments?: { url: string; filename: string; content_type?: string }[];
  embeds?: { title?: string; description?: string; fields?: { name: string; value: string }[] }[];
  reactions?: { count: number; emoji: { id: string | null; name: string | null } }[];
  /** The post this one replies to. Null when that post was deleted. */
  referenced_message?: RawMessage | null;
};
type RawChannel = { id: string; name: string; type: number };

function token(): string | null {
  return process.env.DISCORD_BOT_TOKEN?.trim() || null;
}
export function guildId(): string {
  return process.env.DISCORD_GUILD_ID?.trim() || DEFAULT_GUILD_ID;
}
function backfillDays(): number {
  const n = Number(process.env.DISCORD_BACKFILL_DAYS ?? 365);
  return Number.isFinite(n) && n > 0 ? n : 365;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function discordGet<T>(path: string): Promise<{ status: number; body: T | null }> {
  const t = token();
  if (!t) return { status: 0, body: null };
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(`${API}${path}`, { headers: { Authorization: `Bot ${t}` } });
    if (res.status === 429) {
      const j = (await res.json().catch(() => ({}))) as { retry_after?: number };
      await sleep(Math.ceil((j.retry_after ?? 1) * 1000) + 100);
      continue;
    }
    if (!res.ok) return { status: res.status, body: null };
    // Stay well under per-route limits.
    const remaining = Number(res.headers.get("x-ratelimit-remaining"));
    const resetAfter = Number(res.headers.get("x-ratelimit-reset-after"));
    if (remaining === 0 && Number.isFinite(resetAfter)) await sleep(Math.ceil(resetAfter * 1000) + 50);
    return { status: res.status, body: (await res.json()) as T };
  }
  return { status: 429, body: null };
}

/** Text, announcement and active thread channels the bot can see. */
export async function listIndexableChannels(): Promise<RawChannel[]> {
  const g = guildId();
  const [chs, threads] = await Promise.all([
    discordGet<RawChannel[]>(`/guilds/${g}/channels`),
    discordGet<{ threads: RawChannel[] }>(`/guilds/${g}/threads/active`),
  ]);
  const base = (chs.body ?? []).filter((c) => c.type === 0 || c.type === 5);
  const th = (threads.body?.threads ?? []).filter((c) => c.type === 10 || c.type === 11 || c.type === 12);
  return [...base, ...th];
}

export function toStored(m: RawMessage, channelName: string, guild: string): StoredDiscordMessage {
  const embedText = (m.embeds ?? [])
    .map((e) =>
      [
        [e.title, e.description].filter(Boolean).join(" — "),
        // Alert bots put the entry, size and result in fields, not in the description.
        ...(e.fields ?? []).map((f) => `${f.name}: ${f.value}`),
      ]
        .filter(Boolean)
        .join("\n")
    )
    .filter(Boolean)
    .join("\n");
  return {
    id: m.id,
    guild_id: guild,
    channel_id: m.channel_id,
    channel_name: channelName,
    author_id: m.author.id,
    author_name: m.author.global_name || m.author.username,
    content: [m.content, embedText].filter(Boolean).join("\n").slice(0, 8000),
    attachments: (m.attachments ?? []).map((a) => ({ url: a.url, name: a.filename, content_type: a.content_type })),
    created_at: m.timestamp,
    edited_at: m.edited_timestamp,
  };
}

/** Discord snowflakes are 64-bit; compare as BigInt. */
const maxId = (ids: string[]) => ids.reduce((a, b) => (BigInt(b) > BigInt(a) ? b : a));
const minId = (ids: string[]) => ids.reduce((a, b) => (BigInt(b) < BigInt(a) ? b : a));
const snowflakeMs = (id: string) => Number(BigInt(id) >> BigInt(22)) + 1420070400000;

const forbidden = new Set<string>();

export async function syncChannel(ch: RawChannel): Promise<number> {
  const g = guildId();
  let sync = (await getChannelSync(ch.id)) ?? { channel_id: ch.id, newest_id: null, oldest_id: null, backfill_done: false };
  let stored = 0;

  const save = (msgs: RawMessage[]) => upsertDiscordMessages(msgs.map((m) => toStored(m, ch.name, g)));

  // 1) New messages.
  if (!sync.newest_id) {
    const r = await discordGet<RawMessage[]>(`/channels/${ch.id}/messages?limit=100`);
    if (r.status === 403 || r.status === 404) {
      if (!forbidden.has(ch.id)) console.warn(`[discord-index] no access to #${ch.name} (${r.status}) — skipping`);
      forbidden.add(ch.id);
      return 0;
    }
    const msgs = r.body ?? [];
    await save(msgs);
    stored += msgs.length;
    const ids = msgs.map((m) => m.id);
    sync = {
      ...sync,
      newest_id: ids.length ? maxId(ids) : "0",
      oldest_id: ids.length ? minId(ids) : null,
      backfill_done: msgs.length < 100,
    };
  } else {
    for (let p = 0; p < NEW_PAGES_PER_CYCLE; p++) {
      const r = await discordGet<RawMessage[]>(`/channels/${ch.id}/messages?limit=100&after=${sync.newest_id}`);
      const msgs = r.body ?? [];
      if (msgs.length === 0) break;
      await save(msgs);
      stored += msgs.length;
      sync = { ...sync, newest_id: maxId(msgs.map((m) => m.id)), oldest_id: sync.oldest_id ?? minId(msgs.map((m) => m.id)) };
      if (msgs.length < 100) break;
    }
  }

  // 2) History, a few pages per cycle.
  const cutoff = Date.now() - backfillDays() * 86_400_000;
  for (let p = 0; p < BACKFILL_PAGES_PER_CYCLE && !sync.backfill_done && sync.oldest_id; p++) {
    if (snowflakeMs(sync.oldest_id) < cutoff) {
      sync = { ...sync, backfill_done: true };
      break;
    }
    const r = await discordGet<RawMessage[]>(`/channels/${ch.id}/messages?limit=100&before=${sync.oldest_id}`);
    const msgs = r.body ?? [];
    if (msgs.length === 0) {
      sync = { ...sync, backfill_done: true };
      break;
    }
    await save(msgs);
    stored += msgs.length;
    sync = { ...sync, oldest_id: minId(msgs.map((m) => m.id)), backfill_done: msgs.length < 100 };
  }

  await saveChannelSync({ ...sync, channel_name: ch.name });
  return stored;
}

let running = false;
let started = false;

async function cycle(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const channels = await listIndexableChannels();
    let total = 0;
    for (const ch of channels) {
      if (forbidden.has(ch.id)) continue;
      try {
        total += await syncChannel(ch);
      } catch (e) {
        console.warn(`[discord-index] #${ch.name} sync failed:`, e instanceof Error ? e.message : e);
      }
    }
    if (total > 0) console.log(`[discord-index] stored ${total} messages across ${channels.length} channels`);
  } catch (e) {
    console.warn("[discord-index] cycle failed:", e instanceof Error ? e.message : e);
  } finally {
    running = false;
  }
}

/** Start the poller once per process. No-op without DISCORD_BOT_TOKEN or when DISCORD_INDEX=0. */
export function ensureDiscordIndexer(): void {
  if (started) return;
  if (!token() || process.env.DISCORD_INDEX?.trim() === "0") return;
  started = true;
  console.log(`[discord-index] starting — guild ${guildId()}, history ${backfillDays()} days`);
  void cycle();
  setInterval(() => void cycle(), POLL_MS).unref?.();
  // Screenshot reads run on their own clock so slow image reads never delay message sync.
  const reads = () =>
    void readScreenshots().catch((e) => console.warn("[discord-index] screenshot reads failed:", e instanceof Error ? e.message : e));
  setTimeout(reads, 20_000).unref?.();
  setInterval(reads, POLL_MS).unref?.();
}
