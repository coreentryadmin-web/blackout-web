import { dbQuery } from "@/lib/db";
import { toStored } from "@/lib/discord-index/ingest";
import { ensureDiscordTables, upsertDiscordMessages } from "@/lib/discord-index/store";
import { canSendTo, findCommandChannel } from "./channels";
import { faceByName, faceUrl } from "./faces";
import { claimNext, ensureOutbox, failStale, finishMessage, type OutboxRow } from "./outbox";
import { isLeading, touchChannel } from "./lane";
import { botBody, webhookBody } from "./outgoing";

const API = "https://discord.com/api/v10";
const GUILD = process.env.DISCORD_GUILD_ID?.trim() || "1504001263795306587";
const POLL_MS = 1_000;
const HOOK_NAME = "BLACKOUT website";

type Posted = Parameters<typeof toStored>[0];
type Hook = { id: string; token?: string; name?: string | null; type?: number };
/** null = the bot may not manage webhooks in that channel, so it posts as itself. */
const hooks = new Map<string, Hook | null>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T | null }> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        // A webhook URL carries its own token; the bot token goes only to bot endpoints.
        ...(path.startsWith("/webhooks/") ? {} : { Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN?.trim()}` }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    // 429 means Discord did not accept the message, so trying again cannot post it twice.
    if (res.status === 429 && attempt < 3) {
      const j = (await res.json().catch(() => ({}))) as { retry_after?: number };
      await sleep(Math.min(10_000, Math.ceil((j.retry_after ?? 1) * 1000) + 100));
      continue;
    }
    return { status: res.status, body: res.ok ? ((await res.json().catch(() => null)) as T | null) : null };
  }
}

async function hookFor(channelId: string): Promise<Hook | null> {
  const known = hooks.get(channelId);
  if (known !== undefined) return known;
  const list = await call<Hook[]>("GET", `/channels/${channelId}/webhooks`);
  let hook = list.body?.find((h) => h.name === HOOK_NAME && h.token) ?? null;
  if (!hook && list.status === 200) hook = (await call<Hook>("POST", `/channels/${channelId}/webhooks`, { name: HOOK_NAME })).body;
  if (!hook) console.warn(`[command-center] no webhook in ${channelId} (${list.status}) — posting as the bot`);
  const usable = hook?.token ? hook : null;
  // Remember a refusal, but look again after a temporary failure.
  if (usable || list.status === 403 || list.status === 200) hooks.set(channelId, usable);
  return usable;
}

async function post(m: OutboxRow): Promise<Posted> {
  const hook = await hookFor(m.channel_id);
  if (hook) {
    const face = faceByName(m.author_name);
    const r = await call<Posted>("POST", `/webhooks/${hook.id}/${hook.token}?wait=true`, webhookBody(m.author_name, m.content, face && faceUrl(face, 256)));
    if (r.body) return r.body;
    // Deleted in Discord's settings: forget it and use the bot this once.
    if (r.status !== 404) throw new Error(`webhook ${r.status}`);
    hooks.delete(m.channel_id);
  }
  const r = await call<Posted>("POST", `/channels/${m.channel_id}/messages`, botBody(m.author_name, m.content));
  if (!r.body) throw new Error(`bot ${r.status}`);
  return r.body;
}

async function saveNow(msg: Posted): Promise<void> {
  await ensureDiscordTables();
  const r = await dbQuery<{ channel_name: string }>(`SELECT channel_name FROM discord_channel_sync WHERE channel_id = $1`, [msg.channel_id]);
  const name = r.rows[0]?.channel_name ?? findCommandChannel(msg.channel_id)?.name ?? "";
  await upsertDiscordMessages([toStored(msg, name, GUILD)]);
}

async function drain(): Promise<void> {
  for (let m = await claimNext(); m; m = await claimNext()) {
    try {
      const channel = findCommandChannel(m.channel_id);
      if (!channel || !canSendTo(channel)) throw new Error("channel not allowed");
      const msg = await post(m);
      // Store before "sent", so the message never blinks out between the two lists on the page.
      await saveNow(msg).catch((e) => console.warn("[command-center] sent but not stored yet:", e instanceof Error ? e.message : e));
      await finishMessage(m.id, { discordId: msg.id });
      touchChannel(m.channel_id);
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      console.warn(`[command-center] send failed in ${m.channel_id}: ${error}`);
      await finishMessage(m.id, { error });
    }
  }
}

let started = false;
let busy = false;

/** Works only while this process leads (lane.ts). No-op without DISCORD_BOT_TOKEN. */
export function ensureCommandCenterSender(): void {
  if (started || !process.env.DISCORD_BOT_TOKEN?.trim()) return;
  started = true;
  console.log("[command-center] sender started");
  let ticks = 0;
  const tick = async () => {
    if (busy || !isLeading()) return;
    busy = true;
    try {
      await ensureOutbox();
      if (ticks++ % 20 === 0) await failStale();
      await drain();
    } catch (e) {
      console.warn("[command-center] sender tick failed:", e instanceof Error ? e.message : e);
    } finally {
      busy = false;
    }
  };
  setInterval(() => void tick(), POLL_MS).unref?.();
}
