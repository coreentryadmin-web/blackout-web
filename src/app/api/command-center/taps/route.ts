import { NextRequest, NextResponse } from "next/server";
import { resolveAdminApi } from "@/lib/admin-access";
import { POKE } from "@/lib/command-center/snapshot";
import { TAP_KINDS, myTaps, setTap } from "@/lib/command-center/taps";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";
import { redisPublish } from "@/lib/redis-pubsub";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/** What the caller has tapped. Admin-only in preview. */
export async function GET() {
  const { actor, denied } = await resolveAdminApi();
  if (denied || !actor) return denied ?? reply({ error: "Forbidden" }, 403);
  try {
    return reply(await myTaps(actor.userId));
  } catch {
    return reply({ error: "Unavailable" }, 503);
  }
}

/** Tap or untap: "in" and "out" on a trade, "like" on a message. All are named by a Discord message id. */
export async function POST(req: NextRequest) {
  const { actor, denied } = await resolveAdminApi();
  if (denied || !actor) return denied ?? reply({ error: "Forbidden" }, 403);
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const kind = TAP_KINDS.find((k) => k === b.kind);
  if (!kind || typeof b.target !== "string" || !/^\d{15,22}$/.test(b.target) || typeof b.on !== "boolean") return reply({ error: "Bad request" }, 400);
  try {
    await setTap(kind, b.target, actor.userId, b.on);
    void redisPublish(POKE, "tap");
    return reply({ ok: true });
  } catch {
    return reply({ error: "Not saved" }, 503);
  }
}
