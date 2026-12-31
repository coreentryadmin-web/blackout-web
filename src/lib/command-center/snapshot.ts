import { createHash } from "node:crypto";
import { dbQuery } from "@/lib/db";
import { ensureDiscordTables } from "@/lib/discord-index/store";
import { redisPublish, redisSubscribe } from "@/lib/redis-pubsub";
import { sharedCacheGet, sharedCacheSet } from "@/lib/shared-cache";
import { COMMAND_CHANNELS } from "./channels";
import { faceKey, faceOf } from "./faces";
import type { Mark } from "./marks";
import { toMessages, type CommandMessage, type Extras, type StoredPost } from "./messages";
import { countTaps, type Taps } from "./taps";
import { isAlertBot } from "./parse-alert";
import { buildTrades, type Trade } from "./trades";

/**
 * Everything the page shows, built by the market-worker and handed to the web servers through Redis.
 * Reading a page therefore never touches Postgres: with one query per open tab, about one load in
 * five was failing on "connection timeout" while the database was busy.
 */
export type Head = { id: string; at: string; author: string; text: string };
export type Snapshot = {
  /** Changes only when the content does, so an unchanged poll costs a few bytes. */
  v: string;
  at: string;
  trades: Trade[];
  marks: Record<string, Mark>;
  heads: Record<string, Head>;
  messages: Record<string, CommandMessage[]>;
  taps: Taps;
  /** Discord pictures (faces.ts), by a message's `who`, and by channel for the trader who runs it. */
  faces: Record<string, string>;
};

const KEY = "command-center:snapshot:v4";
/** Redis channels: a new snapshot is out, and "something on the site changed, build one". */
export const NEWS = "command-center:news";
export const POKE = "command-center:poke";
const TTL_SEC = 30 * 60;
const TRADE_DAYS = 45;
const MESSAGES = 80;
const IDS = COMMAND_CHANNELS.map((c) => c.id);

type Row = { id: string; channel_id: string; author_id: string; author_name: string; content: string; attachments: StoredPost["attachments"]; at: Date | string; edited: Date | string | null };
const toPost = (r: Row): StoredPost => ({
  id: r.id,
  channel_id: r.channel_id,
  author: r.author_name,
  author_id: r.author_id,
  content: r.content,
  attachments: r.attachments ?? [],
  at: new Date(r.at).toISOString(),
  edited_at: r.edited ? new Date(r.edited).toISOString() : null,
});

/** Whoever posts most in a trader's channel is the trader. The shared alert bot posts in all of them. */
function mainPoster(posts: StoredPost[]): string | null {
  const n = new Map<string, number>();
  for (const p of posts) if (p.author_id && !isAlertBot(p.author)) n.set(faceKey(p.author_id, p.author), (n.get(faceKey(p.author_id, p.author)) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export async function buildSnapshot(marks: Record<string, Mark>, extras?: Extras): Promise<Snapshot> {
  await ensureDiscordTables();
  const cols = `m.id, m.channel_id, m.author_id, m.author_name, m.content, m.attachments, m.created_at AS at, m.edited_at AS edited`;
  const recent = await dbQuery<Row>(
    `SELECT ${cols} FROM unnest($1::text[]) AS c(id)
       CROSS JOIN LATERAL (SELECT * FROM discord_messages d WHERE d.channel_id = c.id ORDER BY d.created_at DESC LIMIT $2) m
      ORDER BY m.created_at`,
    [IDS, MESSAGES]
  );
  const traderIds = COMMAND_CHANNELS.filter((c) => c.trader).map((c) => c.id);
  const history = await dbQuery<Row>(
    `SELECT ${cols} FROM discord_messages m
      WHERE m.channel_id = ANY($1::text[]) AND m.created_at >= now() - ($2::int * interval '1 day')
      ORDER BY m.created_at`,
    [traderIds, TRADE_DAYS]
  );
  const taps = await countTaps();
  const group = (rows: Row[]) => {
    const g = new Map<string, StoredPost[]>();
    for (const r of rows) g.set(r.channel_id, [...(g.get(r.channel_id) ?? []), toPost(r)]);
    return g;
  };
  const chat = group(recent.rows);
  const posts = group(history.rows);

  const trades: Trade[] = [];
  const heads: Record<string, Head> = {};
  const messages: Record<string, CommandMessage[]> = {};
  const faces: Record<string, string> = {};
  const face = (key: string, who: string) => {
    const f = faceOf(who);
    if (f) faces[key] = f;
  };
  for (const c of COMMAND_CHANNELS) {
    if (c.trader) {
      const mine = posts.get(c.id) ?? [];
      trades.push(...buildTrades(mine, c));
      // Someone quiet for longer than that still has their last posts here.
      const owner = mainPoster(mine) ?? mainPoster(chat.get(c.id) ?? []);
      if (owner) face(c.id, owner);
    }
    const m = (messages[c.id] = toMessages(chat.get(c.id) ?? [], c, extras, faceKey));
    for (const x of m) if (x.who) face(x.who, x.who);
    const last = m.at(-1);
    if (last) heads[c.id] = { id: last.id, at: last.at, author: last.author, text: last.text.slice(0, 90) };
  }
  trades.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const open = new Set(trades.filter((t) => t.status === "open").map((t) => t.id));
  const body = {
    trades: [...trades.filter((t) => open.has(t.id)), ...trades.filter((t) => !open.has(t.id)).slice(0, 120)],
    marks: Object.fromEntries(Object.entries(marks).filter(([id]) => open.has(id))),
    heads,
    messages,
    taps,
    faces,
  };
  return { v: createHash("sha1").update(JSON.stringify(body)).digest("hex").slice(0, 16), at: new Date().toISOString(), ...body };
}

export async function publishSnapshot(s: Snapshot): Promise<void> {
  await sharedCacheSet(KEY, s, TTL_SEC);
  await redisPublish(NEWS, s.v);
}

let local: { at: number; value: Snapshot } | null = null;
let inflight: Promise<Snapshot | null> | null = null;
let builtAt = 0;

async function load(): Promise<Snapshot | null> {
  const s = await sharedCacheGet<Snapshot>(KEY).catch(() => null);
  if (s) return s;
  // Only before the worker's first publish, or if Redis lost it: build once here, not on every poll.
  if (Date.now() - builtAt < 20_000) return null;
  builtAt = Date.now();
  return buildSnapshot({});
}

/** The newest snapshot there is. On a failed read the last good one is served, with its own time. */
export async function readSnapshot(): Promise<Snapshot | null> {
  if (local && Date.now() - local.at < 1_500) return local.value;
  inflight ??= load()
    .catch((e) => {
      console.warn("[command-center] snapshot read failed:", e instanceof Error ? e.message : e);
      return null;
    })
    .finally(() => {
      inflight = null;
    });
  const s = await inflight;
  if (s) local = { at: Date.now(), value: s };
  return s ?? local?.value ?? null;
}

/** Calls back whenever the worker has published. Returns null when Redis can't tell us. */
export async function onNews(tell: (v: string) => void): Promise<(() => void) | null> {
  const sub = await redisSubscribe(NEWS, (v) => {
    // The copy held here is out of date from this moment.
    if (local && local.value.v !== v) local.at = 0;
    tell(v);
  });
  if (sub.subscribed) return sub.unsubscribe;
  sub.unsubscribe();
  return null;
}
