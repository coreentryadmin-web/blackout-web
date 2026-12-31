import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin-access";
import { findCommandChannel } from "@/lib/command-center/channels";
import { aboutTrade } from "@/lib/command-center/about";
import { readSnapshot } from "@/lib/command-center/snapshot";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Every trader's trades, plus the messages of the channels asked for. Admin-only while in preview. */
export async function GET(req: NextRequest) {
  const denied = await requireAdminApi();
  if (denied) return denied;
  const s = await readSnapshot();
  if (!s) return NextResponse.json({ error: "Feed unavailable" }, { status: 503, headers: NO_STORE_HEADERS });
  const q = req.nextUrl.searchParams;
  if (q.get("v") === s.v) return NextResponse.json({ v: s.v, at: s.at, same: true }, { headers: NO_STORE_HEADERS });
  const ids = (q.get("channels") ?? "").split(",").filter((id) => findCommandChannel(id)).slice(0, 8);
  const messages = Object.fromEntries(ids.map((id) => [id, s.messages[id] ?? []]));
  const trade = s.trades.find((t) => t.id === q.get("about"));
  const about = trade ? { id: trade.id, messages: aboutTrade(trade, s.messages) } : null;
  return NextResponse.json({ v: s.v, at: s.at, about, trades: s.trades, marks: s.marks, heads: s.heads, taps: s.taps, faces: s.faces, messages }, { headers: NO_STORE_HEADERS });
}
