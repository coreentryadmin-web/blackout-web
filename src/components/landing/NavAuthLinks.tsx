"use client";

import Link from "next/link";
import { useMarketingSignedIn } from "@/lib/use-marketing-signed-in";

// NavAuthLinks — marketing nav auth block, resilient to static generation and edge caching.
// Server passes its best guess; __client_uat wins on the FIRST client render, then /api/auth/me
// verifies the session so expired cookies don't keep showing "Open desk".
//
// Signed in: "Account" + "Sign out" + "Open desk →". Sign out goes to /sign-out, which mounts the
// auth provider itself — marketing pages render without it.

export function NavAuthLinks({ signedIn: initial }: { signedIn: boolean }) {
  const signedIn = useMarketingSignedIn(initial);

  if (signedIn) {
    return (
      <>
        <Link href="/account" prefetch={false} className="nav-signin">
          Account
        </Link>
        <Link href="/sign-out" prefetch={false} className="nav-signin">
          Sign out
        </Link>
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
