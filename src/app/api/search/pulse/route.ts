import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin-access";
import { getNetworkPulse } from "@/lib/search/pulse";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * NETWORK page pulse: index stats, leaderboard, live wins tape and recent Discord posts.
 * Admin-only like /api/search/ask, because the feed can show private channels.
 */
export async function GET() {
  const denied = await requireAdminApi();
  if (denied) return denied;
  try {
    return NextResponse.json(await getNetworkPulse(), { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ error: "Pulse unavailable" }, { status: 503, headers: NO_STORE_HEADERS });
  }
}
