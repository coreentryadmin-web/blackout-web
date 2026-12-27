"use client";

import Link from "next/link";
import { useMarketingSignedIn } from "@/lib/use-marketing-signed-in";

// NavAuthLinks — marketing nav auth block, resilient to static generation and edge caching.
// Server passes its best guess; __client_uat wins on the FIRST client render, then /api/auth/me
// verifies the session so expired cookies don't keep showing "Open desk".
//
// Signed in: "Account" + "Sign out" + "Open desk →". Sign out goes through Clerk's browser client
// when it's loaded (marketing pages may render before/without the provider), else the hosted
// sign-out route — so it always works, even from a statically cached page.

type ClerkWindow = Window & { Clerk?: { signOut?: (opts?: { redirectUrl?: string }) => Promise<unknown> } };

async function signOutEverywhere() {
  const clerk = (window as ClerkWindow).Clerk;
  try {
    if (clerk?.signOut) {
      await clerk.signOut({ redirectUrl: "/" });
      return;
    }
  } catch {
    /* fall through to a hard reload below */
  }
  window.location.href = "/sign-in";
}

export function NavAuthLinks({ signedIn: initial }: { signedIn: boolean }) {
  const signedIn = useMarketingSignedIn(initial);

  if (signedIn) {
    return (
      <>
        <Link href="/account" prefetch={false} className="nav-signin">
          Account
        </Link>
        <button type="button" onClick={() => void signOutEverywhere()} className="nav-signin nav-signout">
          Sign out
        </button>
        <Link href="/dashboard" prefetch={false} className="nav-join">
          Open desk <span className="cta-arrow">→</span>
        </Link>
      </>
    );
  }
  return (
    <>
      <Link href="/sign-in" prefetch={false} className="nav-signin">
        Sign in
      </Link>
      <Link href="/sign-up" prefetch={false} className="nav-join">
        Get access <span className="cta-arrow">→</span>
      </Link>
    </>
  );
}

export default NavAuthLinks;
