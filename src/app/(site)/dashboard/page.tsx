import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/**
 * SPX Slayer is taken down from the site (owner call, 2026-12-23). `/dashboard` is still where every
 * "Open desk" button, the nav and the iOS header point, so it now lands members on HELIX (/flows, owner call 2026-12-23) instead
 * of SPX Slayer. The SPX Slayer feature code stays in `@/features/spx` (admin terminal still uses it)
 * so it can come back by restoring the old page.
 */
export default function DashboardPage() {
  redirect("/flows");
}
