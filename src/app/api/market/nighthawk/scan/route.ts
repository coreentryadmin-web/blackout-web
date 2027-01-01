import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeCronOrTierApi } from "@/lib/market-api-auth";
import { requireToolApi } from "@/lib/tool-access-server";
import { getMarketScan, getScanChart } from "@/lib/nighthawk/scan";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/market/nighthawk/scan — every name with big option trades this session. `?t=MU` — that name's chart. */
export async function GET(req: NextRequest) {
  const authResult = await authorizeCronOrTierApi(req, "premium");
  if (authResult instanceof Response) return authResult;
  if (authResult.via === "user") {
    const denied = await requireToolApi("nighthawk");
    if (denied) return denied;
  }
  const t = req.nextUrl.searchParams.get("t");
  try {
    if (t == null) return NextResponse.json(await getMarketScan(), { headers: NO_STORE_HEADERS });
    const chart = await getScanChart(t);
    return chart ? NextResponse.json(chart, { headers: NO_STORE_HEADERS }) : NextResponse.json({ error: "Not in today's scan" }, { status: 404, headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ error: "Scan unavailable" }, { status: 503, headers: NO_STORE_HEADERS });
  }
}
