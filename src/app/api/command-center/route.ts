import { NextRequest, NextResponse } from "next/server";
import { resolveAdminApi } from "@/lib/admin-access";
import { DEFAULT_CHANNEL_ID, findCommandChannel } from "@/lib/command-center/channels";
import { getCommandCenterFeed } from "@/lib/command-center/feed";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Command Center alerts and one channel's messages. Admin-only while it is in preview. */
export async function GET(req: NextRequest) {
  const { actor, denied } = await resolveAdminApi();
  if (denied || !actor) return denied ?? new Response(null, { status: 403 });
  const channel = findCommandChannel(req.nextUrl.searchParams.get("channel") ?? DEFAULT_CHANNEL_ID);
  if (!channel) return NextResponse.json({ error: "Unknown channel" }, { status: 404, headers: NO_STORE_HEADERS });
  try {
    return NextResponse.json(await getCommandCenterFeed(channel, actor.userId), { headers: NO_STORE_HEADERS });
  } catch (e) {
    console.warn("[command-center] feed failed:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Feed unavailable" }, { status: 503, headers: NO_STORE_HEADERS });
  }
}
