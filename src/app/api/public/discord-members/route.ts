// Public, unauthenticated Discord member count — powers the Discord card in the site's Features
// menu (the homepage and pricing page read it server-side). Only returns one public number that
// Discord's own invite API already exposes; rate-limited per IP, and readDiscordMemberCount caches
// the upstream call, so this can't be used to hammer Discord.
import { NextRequest, NextResponse } from "next/server";
import { readDiscordMemberCount } from "@/lib/discord-invite";
import { getClientIp, checkIpRateLimit, rateLimitHeaders } from "@/lib/ip-rate-limit";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const ip = getClientIp(req);
  const rl = await checkIpRateLimit(ip, "public:discord-members", 30, 60);
  const headers = { ...NO_STORE_HEADERS, ...rateLimitHeaders(rl) };
  if (!rl.ok) return NextResponse.json({ error: "Too many requests" }, { status: 429, headers });
  const members = await readDiscordMemberCount();
  return NextResponse.json({ members }, { headers });
}
