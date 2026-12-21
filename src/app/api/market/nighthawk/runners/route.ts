import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeCronOrTierApi } from "@/lib/market-api-auth";
import { requireToolApi } from "@/lib/tool-access-server";
import { getRunnerHunt } from "@/lib/nighthawk/runner-hunt";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/market/nighthawk/runners — Runner Hunt: today's flow-flagged $1–$3 0DTE contracts + graded record. */
export async function GET(req: NextRequest) {
  const authResult = await authorizeCronOrTierApi(req, "premium");
  if (authResult instanceof Response) return authResult;
  if (authResult.via === "user") {
    const denied = await requireToolApi("nighthawk");
    if (denied) return denied;
  }
  try {
    return NextResponse.json(await getRunnerHunt(), { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ error: "Runner Hunt unavailable" }, { status: 503, headers: NO_STORE_HEADERS });
  }
}
