import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeCronOrTierApi } from "@/lib/market-api-auth";
import { companyIcon } from "@/lib/nighthawk/company-icon";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/market/nighthawk/icon?t=NVDA — a radar company's icon, from our market data plan. 404 when there is none. */
export async function GET(req: NextRequest) {
  const authResult = await authorizeCronOrTierApi(req, "premium");
  if (authResult instanceof Response) return authResult;
  const icon = await companyIcon(req.nextUrl.searchParams.get("t") ?? "");
  if (!icon) return new NextResponse(null, { status: 404, headers: { "Cache-Control": "private, max-age=3600" } });
  return new NextResponse(new Uint8Array(icon.bytes), {
    headers: { "Content-Type": icon.type, "Cache-Control": "private, max-age=604800", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" },
  });
}
