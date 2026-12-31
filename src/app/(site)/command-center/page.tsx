import type { Metadata } from "next";
import localFont from "next/font/local";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth-server";
import { isAdminUser } from "@/lib/admin-access";
import { PageShell } from "@/components/ui/PageShell";
import styles from "@/components/command-center/CommandCenter.module.css";
import { CommandCenterClient } from "@/components/command-center/CommandCenterClient";
import { noindexPageMetadata } from "@/lib/page-metadata";

export const dynamic = "force-dynamic";

export const metadata: Metadata = noindexPageMetadata("Command Center · BlackOut", "/command-center");

const archivo = localFont({
  src: "../../fonts/archivo-wdth.woff2",
  weight: "100 900",
  display: "swap",
  variable: "--font-archivo",
  declarations: [{ prop: "font-stretch", value: "62% 125%" }],
});

export default async function CommandCenterPage() {
  // Admin-only while Command Center is in preview.
  const { userId, sessionClaims } = await auth();
  if (!userId || !(await isAdminUser(userId, sessionClaims as Record<string, unknown> | null))) redirect("/");
  return (
    <PageShell backdrop={false} fullBleed className={`${archivo.variable} ${styles.page}`} contentClassName="!py-0">
      <CommandCenterClient />
    </PageShell>
  );
}
