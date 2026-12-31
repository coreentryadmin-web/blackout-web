import { dbQuery } from "@/lib/db";
import { discordGet, guildId, toStored, type RawMessage } from "@/lib/discord-index/ingest";
import { ensureDiscordTables, upsertDiscordMessages } from "@/lib/discord-index/store";
import { CLOSE_MIN, OPEN_MIN, etMinutes } from "./bars";
import { COMMAND_CHANNELS, type CommandChannel } from "./channels";
import { redisSubscribe } from "@/lib/redis-pubsub";
import { notify } from "./alerts";
import { seeFaces } from "./faces";
import { startGateway, type Gateway } from "./gateway";
import { holdLease } from "./lease";
import { fetchMarks, type Mark } from "./marks";
import type { Extras } from "./messages";
import { POKE, buildSnapshot, publishSnapshot, type Snapshot } from "./snapshot";

/**
 * The page's own import. Discord tells us the moment something happens in a channel (gateway.ts) and
 * this reads that channel's latest page right away, applying new, edited and deleted posts. A slower
 * sweep of every channel catches anything the live connection missed, and is all there is without it.
 *
 * It runs in its own small process (src/worker/command-center.ts). The market-worker keeps a standby
 * that takes over when that process stops renewing its lease.
 */
const SWEEP_MS = 7_000;
const SWEEP_LIVE_MS = 30_000;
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
const print = (m: RawMessage) => JSON.stringify([m.content, m.edited_timestamp, m.embeds?.map((e) => [e.title, e.description, e.fields]), m.attachments?.map((a) => a.filename), m.reactions?.map((x) => [x.emoji.name, x.count]), m.referenced_message?.id]);

/** Reactions and replies, kept in memory: they are only shown on recent posts, which every start re-reads. */
const extras: Extras = new Map();
function remember(m: RawMessage): void {
  const re = m.referenced_message;
  const reactions = (m.reactions ?? []).flatMap((x) => (x.emoji.name ? [{ name: x.emoji.name, id: x.emoji.id, count: x.count }] : []));
  if (!re && !reactions.length) extras.delete(m.id);
  else
    extras.set(m.id, {
      reactions: reactions.sort((a, b) => b.count - a.count).slice(0, 6),
      re: re ? { author: re.author.global_name || re.author.username, text: toStored(re, "", "").content.slice(0, 200) } : null,
    });
}

async function channelName(c: CommandChannel): Promise<string> {
  const known = names.get(c.id);
  if (known) return known;
  const r = await dbQuery<{ channel_name: string }>(`SELECT channel_name FROM discord_channel_sync WHERE channel_id = $1`, [c.id]);
  const name = r.rows[0]?.channel_name;
  if (name) names.set(c.id, name);
  return name ?? c.name;
}

async function save(c: CommandChannel, msgs: RawMessage[]): Promise<number> {
  const faces = seeFaces(msgs) ? 1 : 0;
  const changed = msgs.filter((m) => {
    const s = seen.get(m.id);
    return !s || s.print !== print(m) || s.linkUntil - Date.now() < LINK_MARGIN_MS;
  });
  if (!changed.length) return faces;
  const name = await channelName(c);
  await upsertDiscordMessages(changed.map((m) => toStored(m, name, guildId())));
  for (const m of changed) remember(m);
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
  for (const x of r.rows) {
    seen.delete(x.id);
    extras.delete(x.id);
  }
  return r.rows.length;
}

const lastIds = new Map<string, string>();

async function syncChannelPage(c: CommandChannel): Promise<number> {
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
let marksFor = "";
let last: Snapshot | null = null;
let looked = false;

function marketOpen(now: number): boolean {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short" }).format(now);
  const m = etMinutes(now);
  // Prices arrive late on this plan, so keep reading for a while after the close.
  return !/Sat|Sun/.test(day) && m >= OPEN_MIN && m < CLOSE_MIN + 30;
}

const openIds = (s: Snapshot) => s.trades.filter((t) => t.status === "open").map((t) => t.id).join();
const why = (e: unknown) => (e instanceof Error ? e.message : e);

async function refresh(): Promise<void> {
  last = await buildSnapshot(marks, extras);
  await publishSnapshot(last);
  // On the first look only the last two minutes count: enough to cover a hand-over between workers.
  const since = Date.now() - (looked ? 5 : 2) * 60_000;
  looked = true;
  void notify(last.trades, since).catch((e) => console.warn("[command-center] alerts:", why(e)));
  if (openIds(last) !== marksFor) void price();
}

let pricing = false;
/** Prices are fetched on the side: a new alert never waits for them. */
async function price(): Promise<void> {
  if (pricing || !last || !leading) return;
  pricing = true;
  try {
    marksFor = openIds(last);
    marks = await fetchMarks(last.trades);
    want();
  } catch (e) {
    console.warn("[command-center] prices:", why(e));
  } finally {
    pricing = false;
  }
}

const dirty = new Set<string>();
let wanted = false;
let busy = false;
/** When the work last completed. The worker's health check reads it. */
let doneAt = Date.now();
export const laneDoneAt = () => doneAt;

async function pump(): Promise<void> {
  if (busy || !leading) return;
  busy = true;
  try {
    while (leading && (dirty.size || wanted)) {
      const now = COMMAND_CHANNELS.filter((c) => dirty.has(c.id));
      dirty.clear();
      let changed = wanted;
      wanted = false;
      for (let i = 0; i < now.length; i += 3) {
        const got = await Promise.all(
          now.slice(i, i + 3).map((c) =>
            syncChannelPage(c).catch((e) => {
              console.warn(`[command-center] ${c.name} not refreshed:`, why(e));
              return 0;
            })
          )
        );
        changed ||= got.some(Boolean);
      }
      // Nothing new: still publish now and then, so the page can tell "quiet" from "stopped".
      if (changed || !last || Date.now() - Date.parse(last.at) > 20_000) await refresh();
      doneAt = Date.now();
    }
  } catch (e) {
    console.warn("[command-center] lane failed:", why(e));
    wanted = true;
  } finally {
    busy = false;
  }
}

/** Build a new snapshot soon. */
function want(): void {
  wanted = true;
  void pump();
}
/** Something happened in this channel. Others are ignored. */
export function touchChannel(id: string): void {
  if (!COMMAND_CHANNELS.some((c) => c.id === id)) return;
  dirty.add(id);
  void pump();
}

let leading = false;
/** Only the leader reads Discord and posts to it. */
export const isLeading = () => leading;
let gateway: Gateway | null = null;
let sweptAt = 0;
let caughtUp = false;

async function lead(): Promise<void> {
  console.log("[command-center] leading");
  gateway = startGateway(touchChannel, () => {
    // Just (re)connected: whatever happened in between was missed.
    sweptAt = 0;
  });
  await ensureDiscordTables().catch(() => {});
  if (caughtUp) return;
  caughtUp = true;
  sweep();
  for (const c of COMMAND_CHANNELS.filter((x) => x.trader)) {
    if (!leading) {
      caughtUp = false;
      return;
    }
    await history(c).catch((e) => console.warn(`[command-center] ${c.name} history:`, why(e)));
  }
  want();
}

function sweep(): void {
  sweptAt = Date.now();
  for (const c of COMMAND_CHANNELS) dirty.add(c.id);
  void pump();
}

let started = false;
/** `primary`: the dedicated worker. Anything else only stands by. No-op without DISCORD_BOT_TOKEN. */
export function ensureCommandCenterLane(primary = false): void {
  if (started || !process.env.DISCORD_BOT_TOKEN?.trim()) return;
  started = true;
  console.log(`[command-center] lane ready (${primary ? "primary" : "standby"})`);
  // A member tapped "I'm in" or liked something on the site.
  void redisSubscribe(POKE, () => leading && want());
  const lease = async () => {
    const mine = await holdLease(primary);
    if (mine === leading) return;
    leading = mine;
    if (mine) void lead();
    else {
      console.log("[command-center] standing by");
      gateway?.stop();
      gateway = null;
    }
  };
  void lease();
  setInterval(() => void lease().catch((e) => console.warn("[command-center] lease:", why(e))), 5_000);
  setInterval(() => {
    if (!leading) return;
    if (Date.now() - sweptAt >= (gateway?.live() ? SWEEP_LIVE_MS : SWEEP_MS)) sweep();
    else if (last && Date.now() - Date.parse(last.at) > 20_000) want();
    // A failed pass leaves work behind; pick it up again.
    else if (dirty.size || wanted) void pump();
  }, 1_000);
  setInterval(() => marketOpen(Date.now()) && void price(), MARK_MS);
}
