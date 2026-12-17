import { NextRequest, NextResponse } from "next/server";
import { searchSite } from "@/lib/search/site-index";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";

export const dynamic = "force-dynamic";

/** Site search over tools, learn guides/articles, glossary and public pages. In-memory, no upstream calls. */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("q")?.trim() ?? "";
  if (!q || q.length > 80) {
    return NextResponse.json({ results: [] }, { headers: NO_STORE_HEADERS });
  }
  const results = searchSite(q, 20).map(({ score: _score, keywords: _kw, ...rest }) => rest);
  return NextResponse.json({ results }, { headers: NO_STORE_HEADERS });
}
