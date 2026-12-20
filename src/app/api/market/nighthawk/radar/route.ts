import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeCronOrTierApi } from "@/lib/market-api-auth";
import { requireToolApi } from "@/lib/tool-access-server";
import { getNightHawkRadar } from "@/lib/nighthawk/radar";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/market/nighthawk/radar — Mag 7 + SPX quotes, intraday sparklines and recent options flow. */
export async function GET(req: NextRequest) {
  const authResult = await authorizeCronOrTierApi(req, "premium");
  if (authResult instanceof Response) return authResult;
  if (authResult.via === "user") {
    const denied = await requireToolApi("nighthawk");
    if (denied) return denied;
  }
  try {
    return NextResponse.json(await getNightHawkRadar(), { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ error: "Radar unavailable" }, { status: 503, headers: NO_STORE_HEADERS });
  }
}
