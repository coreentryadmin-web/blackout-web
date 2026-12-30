import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin-access";
import { toFiveMinute, type ChartBar } from "@/lib/command-center/bars";
import { fetchOption5MinBars } from "@/lib/providers/polygon";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const cache = new Map<string, { at: number; value: Promise<ChartBar[]> }>();
const TTL_MS = 60_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** What one option contract traded at, in 5-minute candles, for the days a trade was on. */
export async function GET(req: NextRequest) {
  const denied = await requireAdminApi();
  if (denied) return denied;
  const q = req.nextUrl.searchParams;
  const occ = q.get("occ") ?? "";
  const from = q.get("from") ?? "";
  const to = q.get("to") ?? "";
  if (!/^O:[A-Z]{1,6}\d{6}[CP]\d{8}$/.test(occ) || !DAY.test(from) || !DAY.test(to) || Date.parse(to) - Date.parse(from) > 60 * 86_400_000)
    return NextResponse.json({ error: "Bad contract or dates" }, { status: 400, headers: NO_STORE_HEADERS });

  const key = `${occ}|${from}|${to}`;
  let hit = cache.get(key);
  if (!hit || Date.now() - hit.at > TTL_MS) {
    hit = { at: Date.now(), value: fetchOption5MinBars(occ, from, to).then(toFiveMinute) };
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
