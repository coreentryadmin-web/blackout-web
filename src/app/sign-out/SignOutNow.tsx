"use client";

import { useEffect, useRef } from "react";
import { useAppAuth } from "@/lib/auth-client";

export function SignOutNow() {
  const { isLoaded, isSignedIn, signOut } = useAppAuth();
  const asked = useRef(false);

  useEffect(() => {
    if (!isLoaded) return;
    if (isSignedIn && !asked.current) {
      asked.current = true;
      signOut();
      return;
    }
    if (!isSignedIn) window.location.replace("/");
  }, [isLoaded, isSignedIn, signOut]);

  return (
    <main style={{ minHeight: "60vh", display: "grid", placeItems: "center", color: "#c3ccd6", fontSize: 15 }}>
      <p role="status">Signing you out…</p>
    </main>
  );
}
