"use client";

import { useCallback, useEffect, useState } from "react";
import type { PublicGexSnapshot, PublicGexTicker } from "@/lib/public-gex-snapshot-types";

/**
 * Self-healing public GEX snapshot: starts from the server seed (which can be hours old behind
 * ISR + edge cache), refetches on mount, then polls every 5s while the tab is visible.
 */
export function usePublicGex(initial: PublicGexSnapshot): PublicGexSnapshot {
  const ticker = (initial.ticker as PublicGexTicker) ?? "SPX";
  const [gamma, setGamma] = useState<PublicGexSnapshot>(initial);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/public/gex-snapshot?ticker=${ticker}`, { cache: "no-store" });
      if (!res.ok) return;
      setGamma(await res.json());
    } catch {
      /* keep showing the last good snapshot */
    }
  }, [ticker]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    let timer: number | undefined;
    const tick = () => {
      if (document.visibilityState === "visible") void load();
    };
    const start = () => {
      window.clearInterval(timer);
      timer = window.setInterval(tick, 5_000);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        tick();
        start();
      } else {
        window.clearInterval(timer);
      }
    };
    tick();
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [load]);

  return gamma;
}
