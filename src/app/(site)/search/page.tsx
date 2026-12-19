import type { Metadata } from "next";
import { PageShell } from "@/components/ui/PageShell";
import { SearchPageClient } from "@/components/search/SearchPageClient";
import { noindexPageMetadata } from "@/lib/page-metadata";

export const dynamic = "force-dynamic";

export const metadata: Metadata = noindexPageMetadata("NETWORK Search Engine · BlackOut", "/search");

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q } = await searchParams;
  return (
    <PageShell backdrop={false} contentClassName="mx-auto max-w-[1280px]">
      <SearchPageClient initialQuery={typeof q === "string" ? q.slice(0, 80) : ""} />
    </PageShell>
  );
}
