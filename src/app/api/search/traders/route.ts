import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin-access";
import { loadTraderCards } from "@/lib/search/trader-cards";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

let cache: { at: number; data: unknown } | null = null;
const TTL_MS = 5 * 60_000;

/** NETWORK trader cards (admin-only until members opt in). Cached 5 minutes per process. */
export async function GET() {
  const denied = await requireAdminApi();
  if (denied) return denied;
  if (!cache || Date.now() - cache.at > TTL_MS) {
    cache = { at: Date.now(), data: { traders: await loadTraderCards(12) } };
  }
  return NextResponse.json(cache.data, { headers: NO_STORE_HEADERS });
}
