import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin-access";
import { indexSymbol, toFiveMinute, type ChartBar } from "@/lib/command-center/bars";
import { fetchIndexMinuteBars, fetchStockMinuteBars } from "@/lib/providers/polygon";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const cache = new Map<string, { at: number; value: Promise<ChartBar[]> }>();
const TTL_MS = 60_000;

/** One session of 5-minute candles for an alert's ticker. */
export async function GET(req: NextRequest) {
  const denied = await requireAdminApi();
  if (denied) return denied;
  const ticker = req.nextUrl.searchParams.get("ticker") ?? "";
  const day = req.nextUrl.searchParams.get("day") ?? "";
  if (!/^[A-Z]{1,5}$/.test(ticker) || !/^\d{4}-\d{2}-\d{2}$/.test(day))
    return NextResponse.json({ error: "Bad ticker or day" }, { status: 400, headers: NO_STORE_HEADERS });

  const key = `${ticker}|${day}`;
  let hit = cache.get(key);
  if (!hit || Date.now() - hit.at > TTL_MS) {
    const index = indexSymbol(ticker);
    const value = (index ? fetchIndexMinuteBars(index, day, day) : fetchStockMinuteBars(ticker, day, day)).then(toFiveMinute);
    hit = { at: Date.now(), value };
    if (cache.size > 200) cache.clear();
    cache.set(key, hit);
  }
  try {
    return NextResponse.json({ bars: await hit.value }, { headers: NO_STORE_HEADERS });
  } catch (e) {
    cache.delete(key);
    console.warn("[command-center] chart failed:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Chart unavailable" }, { status: 503, headers: NO_STORE_HEADERS });
  }
}
