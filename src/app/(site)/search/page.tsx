import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth-server";
import { isAdminUser } from "@/lib/admin-access";
import { PageShell } from "@/components/ui/PageShell";
import { SearchPageClient } from "@/components/search/SearchPageClient";
import { noindexPageMetadata } from "@/lib/page-metadata";

export const dynamic = "force-dynamic";

export const metadata: Metadata = noindexPageMetadata("NETWORK Search Engine · BlackOut", "/search");

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  // Admin-only while NETWORK is in preview: answers and the live feed can quote private channels.
  const { userId, sessionClaims } = await auth();
  if (!userId || !(await isAdminUser(userId, sessionClaims as Record<string, unknown> | null))) redirect("/");
  const { q } = await searchParams;
  return (
    <PageShell backdrop={false} contentClassName="mx-auto max-w-[1280px]">
      <SearchPageClient initialQuery={typeof q === "string" ? q.slice(0, 80) : ""} />
    </PageShell>
  );
}
