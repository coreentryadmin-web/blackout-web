import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin-access";
import { answerQuestion } from "@/lib/search/ask";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * NETWORK Search Engine — ask a question about the site and the Discord server.
 * Admin-only for now: answers can quote private Discord channels.
 */
export async function POST(req: NextRequest) {
  const denied = await requireAdminApi();
  if (denied) return denied;
  const body = (await req.json().catch(() => ({}))) as { q?: unknown };
  const q = typeof body.q === "string" ? body.q.trim() : "";
  if (!q || q.length > 300) {
    return NextResponse.json({ error: "Ask a question (up to 300 characters)." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const result = await answerQuestion(q);
  return NextResponse.json(result, { headers: NO_STORE_HEADERS });
}
