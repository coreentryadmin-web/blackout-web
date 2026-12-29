export const dynamic = "force-dynamic";

import { auth } from "@/lib/auth-server";
import { signedInFromRequestCookies } from "@/lib/clerk-session-cookies";
import { Nav } from "@/components/Nav";
import { DeskSidebar } from "@/components/DeskSidebar";
import { IosAppChrome } from "@/components/ios/IosAppChrome";
import { IosNativePageTransition } from "@/components/ios/IosNativePageTransition";
import { IosAppTabBar } from "@/components/IosAppTabBar";
import { MarketSessionProvider } from "@/components/platform/MarketSessionProvider";
import { MarketPulseLayer } from "@/components/platform/MarketPulseLayer";
import { IosNativeStylesLoader } from "@/components/ios/IosNativeStylesLoader";
import { isAdminUser } from "@/lib/admin-access";
import { lockedToolKeys, type ToolKey } from "@/lib/tool-access";
import { AppShellProviders } from "@/components/providers/AppShellProviders";
import { RunnerAlertToaster } from "@/components/platform/RunnerAlertToaster";
import { jetbrainsMono } from "@/lib/fonts-mono";
import { inter } from "@/lib/fonts-sans";
import "../globals.css";
import "../desk-app.css";

/**
 * Transparent route group — does NOT affect URLs. Hoists the shared <Nav />
 * (a position:fixed banner) so the ~dozen in-app pages no longer each import +
 * render it. Pages keep their own wrapper/backdrop chrome; Nav being pinned to
 * the viewport means its position in the tree is layout-neutral.
 */
export default async function SiteLayout({ children }: { children: React.ReactNode }) {
  // Launch-gate the nav padlocks. Show them ONLY to signed-in, non-admin (paid) users: signed-out
  // visitors see the full showcase (marketing/conversion), admins see everything exactly as today.
  // auth() is cheap; the one getUser (isAdminUser) runs only for signed-in users, and this layout
  // renders once per app-shell entry (preserved across soft-navs), not per page. The page + API
  // gates are the real access boundary — this is cosmetic, so it fails open.
  let lockedTools: ToolKey[] = [];
  let initialSignedIn = false;
  let isAdmin = false;
  try {
    const { userId, sessionClaims } = await auth();
    initialSignedIn = Boolean(userId);
    isAdmin = Boolean(userId) && (await isAdminUser(userId!, sessionClaims));
    if (userId && !isAdmin) lockedTools = lockedToolKeys();
  } catch {
    lockedTools = [];
  }
  if (!initialSignedIn) {
    try {
      initialSignedIn = await signedInFromRequestCookies();
    } catch {
      /* cookie read unavailable — keep auth() guess */
    }
  }

  return (
    <div className={`${jetbrainsMono.variable} ${inter.variable}`}>
    <AppShellProviders>
      {/* VITALS Phase 1 — one shared market-cadence heartbeat behind all in-app
          content. Mounted ONCE here in the real shared (site) layout that wraps
          every product page. MarketPulseLayer is a fixed, pointer-events-none,
          z-index:0 backdrop (behind page content, which sits at z-10), and
          MarketSessionProvider is a client side-effect that publishes the
          --pulse-* cadence vars onto <html>. Both sit before <Nav> so they
          render behind the fixed nav banner and all page chrome. */}
      <MarketSessionProvider />
      <MarketPulseLayer />
      <IosNativeStylesLoader />
      <Nav lockedTools={lockedTools} initialSignedIn={initialSignedIn} />
      {initialSignedIn && <DeskSidebar lockedTools={lockedTools} showNetwork={isAdmin} />}
      <IosAppChrome lockedTools={lockedTools} />
      <IosAppTabBar lockedTools={lockedTools} />
      {initialSignedIn && !lockedTools.includes("nighthawk") && <RunnerAlertToaster />}
      <div className={initialSignedIn ? "desk-sidebar-gutter" : undefined}>
        <IosNativePageTransition>{children}</IosNativePageTransition>
      </div>
    </AppShellProviders>
    </div>
  );
}
