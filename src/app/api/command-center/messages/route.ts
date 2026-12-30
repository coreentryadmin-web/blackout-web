import { NextRequest, NextResponse } from "next/server";
import { resolveAdminApi } from "@/lib/admin-access";
import { canSendTo, findCommandChannel } from "@/lib/command-center/channels";
import { queueMessage, recentSendCount, statusOf } from "@/lib/command-center/outbox";
import { MAX_MESSAGE, cleanMessage, cleanName } from "@/lib/command-center/outgoing";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const reply = (body: object, status: number) => NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/** The database refuses connections in short bursts under load. Both calls are safe to repeat. */
async function again<T>(run: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await run();
    } catch (e) {
      if (i >= 2) throw e;
      await new Promise((r) => setTimeout(r, 300 * (i + 1)));
    }
  }
}

/** Queue a message for Discord. The market-worker posts it a moment later. Admin-only in preview. */
export async function POST(req: NextRequest) {
  const { actor, denied } = await resolveAdminApi();
  if (denied || !actor) return denied ?? reply({ error: "Forbidden" }, 403);

  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const channel = findCommandChannel(typeof b.channel === "string" ? b.channel : null);
  if (!channel || !canSendTo(channel)) return reply({ error: "You can't post to this channel from here." }, 403);
  if (typeof b.id !== "string" || !UUID.test(b.id)) return reply({ error: "Bad request" }, 400);
  const content = cleanMessage(b.text);
  if (!content) return reply({ error: `Write a message of up to ${MAX_MESSAGE} characters.` }, 400);
  const name = cleanName(b.name);
  if (!name) return reply({ error: "Discord won't accept that name. Try another one." }, 400);

  try {
    if ((await again(() => recentSendCount(actor.userId, 10))) >= 5) return reply({ error: "That's a lot at once. Wait a few seconds." }, 429);
    const message = { id: b.id, user_id: actor.userId, channel_id: channel.id, author_name: name, content };
    await again(() => queueMessage(message));
    return reply({ ok: true }, 202);
  } catch (e) {
    console.warn("[command-center] queue failed:", e instanceof Error ? e.message : e);
    return reply({ error: "The message wasn't sent. Try again." }, 503);
  }
}

/** Whether the caller's own messages have reached Discord yet. */
export async function GET(req: NextRequest) {
  const { actor, denied } = await resolveAdminApi();
  if (denied || !actor) return denied ?? reply({ error: "Forbidden" }, 403);
  const ids = (req.nextUrl.searchParams.get("ids") ?? "").split(",").filter((x) => UUID.test(x)).slice(0, 20);
  try {
    return reply(ids.length ? await statusOf(actor.userId, ids) : {}, 200);
  } catch {
    return reply({ error: "Status unavailable" }, 503);
  }
}
