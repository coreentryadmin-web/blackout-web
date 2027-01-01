import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeCronOrTierApi } from "@/lib/market-api-auth";
import { requireToolApi } from "@/lib/tool-access-server";
import { getTomorrow } from "@/lib/nighthawk/tomorrow";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/market/nighthawk/tomorrow?for=2027-01-04&also=PLTR — the next session for Night Hawk's nine names, and for plays outside them. */
export async function GET(req: NextRequest) {
  const authResult = await authorizeCronOrTierApi(req, "premium");
  if (authResult instanceof Response) return authResult;
  if (authResult.via === "user") {
    const denied = await requireToolApi("nighthawk");
    if (denied) return denied;
  }
  const day = req.nextUrl.searchParams.get("for");
  const also = (req.nextUrl.searchParams.get("also") ?? "").toUpperCase().split(",").filter((t) => /^[A-Z]{1,5}$/.test(t)).slice(0, 5);
  try {
    return NextResponse.json(await getTomorrow(day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null, also), { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ error: "Unavailable" }, { status: 503, headers: NO_STORE_HEADERS });
  }
}
