"use client";

import { useEffect, useState } from "react";
import type { PublicGexSnapshot, PublicGexTicker } from "@/lib/public-gex-snapshot-types";

/**
 * Self-healing public GEX snapshot, shared by every component on the page that shows it (hero dealer
 * map, live strip). ONE poller per ticker no matter how many subscribers — two components each polling
 * every 5s blew through the route's 20 req/min per-IP limit and turned most refreshes into 429s.
 *
 * Starts from the server seed (which can be hours old behind ISR + edge cache), refetches on mount,
 * then polls every 5s (same cadence as the snapshot cache) while the tab is visible: 12/min, under
 * the limit. A 429 backs off for the window the route reports.
 */
export const PUBLIC_GEX_POLL_MS = 5_000;

type Listener = (g: PublicGexSnapshot) => void;
type Feed = {
  latest: PublicGexSnapshot | null;
  listeners: Set<Listener>;
  timer: number | undefined;
  pausedUntil: number;
  inFlight: boolean;
};

const feeds = new Map<string, Feed>();

function feedFor(ticker: string): Feed {
  let f = feeds.get(ticker);
  if (!f) {
    f = { latest: null, listeners: new Set(), timer: undefined, pausedUntil: 0, inFlight: false };
    feeds.set(ticker, f);
  }
  return f;
}

async function load(ticker: string, f: Feed) {
  if (f.inFlight || Date.now() < f.pausedUntil || document.visibilityState !== "visible") return;
  f.inFlight = true;
  try {
    const res = await fetch(`/api/public/gex-snapshot?ticker=${ticker}`, { cache: "no-store" });
    if (res.status === 429) {
      const body = (await res.json().catch(() => null)) as { retryAfter?: number } | null;
      f.pausedUntil = Date.now() + Math.max(15, Number(body?.retryAfter) || 30) * 1000;
      return;
    }
    if (!res.ok) return;
    const g = (await res.json()) as PublicGexSnapshot;
    f.latest = g;
    f.listeners.forEach((l) => l(g));
  } catch {
    /* keep showing the last good snapshot */
  } finally {
    f.inFlight = false;
  }
}

function onVisible() {
  if (document.visibilityState !== "visible") return;
  feeds.forEach((f, t) => {
    if (f.listeners.size) void load(t, f);
  });
}

export function usePublicGex(initial: PublicGexSnapshot): PublicGexSnapshot {
  const ticker = ((initial.ticker as PublicGexTicker) ?? "SPX") as string;
  const [gamma, setGamma] = useState<PublicGexSnapshot>(() => feedFor(ticker).latest ?? initial);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const f = feedFor(ticker);
    f.listeners.add(setGamma);
    if (f.latest) setGamma(f.latest);
    if (f.listeners.size === 1) {
      if (feeds.size === 1 || ![...feeds.values()].some((x) => x !== f && x.listeners.size)) {
        document.addEventListener("visibilitychange", onVisible);
      }
      void load(ticker, f);
      f.timer = window.setInterval(() => void load(ticker, f), PUBLIC_GEX_POLL_MS);
    }
    return () => {
      f.listeners.delete(setGamma);
      if (f.listeners.size === 0) {
        window.clearInterval(f.timer);
        f.timer = undefined;
        if (![...feeds.values()].some((x) => x.listeners.size)) {
          document.removeEventListener("visibilitychange", onVisible);
        }
      }
    };
  }, [ticker]);

  return gamma;
}
