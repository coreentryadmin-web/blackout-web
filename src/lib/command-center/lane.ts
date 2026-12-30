import { dbQuery } from "@/lib/db";
import { discordGet, guildId, toStored, type RawMessage } from "@/lib/discord-index/ingest";
import { ensureDiscordTables, upsertDiscordMessages } from "@/lib/discord-index/store";
import { CLOSE_MIN, OPEN_MIN, etMinutes } from "./bars";
import { COMMAND_CHANNELS, type CommandChannel } from "./channels";
import { fetchMarks, type Mark } from "./marks";
import { buildSnapshot, publishSnapshot, type Snapshot } from "./snapshot";

/**
 * The page's own fast import, on the market-worker. The general importer visits all channels once a
 * minute and only ever asks for new posts. Traders here post by the second, and one of them edits a
 * single post from ENTRY to CLOSED, so this re-reads the latest page of each Command Center channel
 * every few seconds and applies new, edited and deleted posts.
 */
const POLL_MS = 7_000;
const PAGE = 50;
const HISTORY_PAGES = 4;
const MARK_MS = 60_000;
/** Discord image links expire after about a day; store a fresh one while there is time to spare. */
const LINK_MARGIN_MS = 6 * 3_600_000;

type Seen = { print: string; linkUntil: number };
const seen = new Map<string, Seen>();
const names = new Map<string, string>();

const linkExpiry = (m: RawMessage) =>
  Math.min(...(m.attachments ?? []).map((a) => parseInt(new URL(a.url).searchParams.get("ex") ?? "", 16) * 1000 || Infinity), Infinity);
const print = (m: RawMessage) => JSON.stringify([m.content, m.edited_timestamp, m.embeds?.map((e) => [e.title, e.description, e.fields]), m.attachments?.map((a) => a.filename)]);

async function channelName(c: CommandChannel): Promise<string> {
  const known = names.get(c.id);
  if (known) return known;
  const r = await dbQuery<{ channel_name: string }>(`SELECT channel_name FROM discord_channel_sync WHERE channel_id = $1`, [c.id]);
  const name = r.rows[0]?.channel_name;
  if (name) names.set(c.id, name);
  return name ?? c.name;
}

async function save(c: CommandChannel, msgs: RawMessage[]): Promise<number> {
  const changed = msgs.filter((m) => {
    const s = seen.get(m.id);
    return !s || s.print !== print(m) || s.linkUntil - Date.now() < LINK_MARGIN_MS;
  });
  if (!changed.length) return 0;
  const name = await channelName(c);
  await upsertDiscordMessages(changed.map((m) => toStored(m, name, guildId())));
  for (const m of changed) seen.set(m.id, { print: print(m), linkUntil: linkExpiry(m) });
  return changed.length;
}

/** Remove stored posts that Discord no longer returns within the page it just sent. */
async function dropDeleted(c: CommandChannel, msgs: RawMessage[], askedAt: number): Promise<number> {
  const ids = msgs.map((m) => m.id);
  const sorted = ids.map(BigInt).sort((a, b) => (a < b ? -1 : 1));
  const r = await dbQuery<{ id: string }>(
    // Newer than the page and only seconds old: that is a post that arrived after we asked.
    `DELETE FROM discord_messages
      WHERE channel_id = $1 AND id::numeric >= $2::numeric AND (id::numeric <= $3::numeric OR created_at < $4) AND NOT (id = ANY($5::text[]))
      RETURNING id`,
    [c.id, String(sorted[0]), String(sorted[sorted.length - 1]), new Date(askedAt - 30_000).toISOString(), ids]
  );
  for (const x of r.rows) seen.delete(x.id);
  return r.rows.length;
}

const lastIds = new Map<string, string>();

export async function syncChannelPage(c: CommandChannel): Promise<number> {
  const askedAt = Date.now();
  const r = await discordGet<RawMessage[]>(`/channels/${c.id}/messages?limit=${PAGE}`);
  if (!r.body?.length) return 0;
  let n = await save(c, r.body);
  // A deletion always changes which posts the page holds, so only then is the database asked.
  const page = r.body.map((m) => m.id).join();
  if (lastIds.get(c.id) !== page) {
    n += await dropDeleted(c, r.body, askedAt);
    lastIds.set(c.id, page);
  }
  return n;
}

/** Once per start: re-read older pages, so posts saved before fields were stored get their numbers. */
async function history(c: CommandChannel): Promise<void> {
  let before = "";
  for (let p = 0; p < HISTORY_PAGES; p++) {
    const r = await discordGet<RawMessage[]>(`/channels/${c.id}/messages?limit=100${before && `&before=${before}`}`);
    if (!r.body?.length) return;
    await save(c, r.body);
    before = r.body[r.body.length - 1].id;
    if (r.body.length < 100) return;
  }
}

let marks: Record<string, Mark> = {};
let marksAt = 0;
let marksFor = "";
let last: Snapshot | null = null;

function marketOpen(now: number): boolean {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short" }).format(now);
  const m = etMinutes(now);
  // Prices arrive late on this plan, so keep reading for a while after the close.
  return !/Sat|Sun/.test(day) && m >= OPEN_MIN && m < CLOSE_MIN + 30;
}

async function refresh(): Promise<void> {
  last = await buildSnapshot(marks);
  const open = last.trades.filter((t) => t.status === "open").map((t) => t.id).join();
  const now = Date.now();
  if (open !== marksFor || (marketOpen(now) && now - marksAt > MARK_MS)) {
    // Publish first: a new alert must not wait for its price.
    await publishSnapshot(last);
    marks = await fetchMarks(last.trades);
    marksAt = now;
    marksFor = open;
    last = await buildSnapshot(marks);
  }
  await publishSnapshot(last);
}

let busy = false;
let again = false;

async function tick(): Promise<void> {
  if (busy) {
    again = true;
    return;
  }
  busy = true;
  try {
    let changed = 0;
    for (let i = 0; i < COMMAND_CHANNELS.length; i += 3) {
      const got = await Promise.all(
        COMMAND_CHANNELS.slice(i, i + 3).map((c) =>
          syncChannelPage(c).catch((e) => {
            console.warn(`[command-center] ${c.name} not refreshed:`, e instanceof Error ? e.message : e);
            return 0;
          })
        )
      );
      changed += got.reduce((a, b) => a + b, 0);
    }
    // Nothing new: still publish now and then, so the page can tell "quiet" from "stopped".
    if (changed || again || !last || Date.now() - Date.parse(last.at) > 20_000) {
      again = false;
      await refresh();
    }
  } catch (e) {
    console.warn("[command-center] lane failed:", e instanceof Error ? e.message : e);
  } finally {
    busy = false;
  }
}

/** Ask for a new snapshot right away, e.g. after the site sent a message. */
export function nudgeLane(): void {
  again = true;
  void tick();
}

let started = false;
/** Ingest worker only. No-op without DISCORD_BOT_TOKEN. */
export function ensureCommandCenterLane(): void {
  if (started || !process.env.DISCORD_BOT_TOKEN?.trim()) return;
  started = true;
  console.log("[command-center] fast lane started");
  void (async () => {
    await ensureDiscordTables().catch(() => {});
    await tick();
    for (const c of COMMAND_CHANNELS.filter((x) => x.trader)) await history(c).catch((e) => console.warn(`[command-center] ${c.name} history:`, e instanceof Error ? e.message : e));
    again = true;
    setInterval(() => void tick(), POLL_MS).unref?.();
  })();
}
