"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Mark } from "@/lib/command-center/marks";
import type { AboutMessage } from "@/lib/command-center/about";
import type { CommandMessage } from "@/lib/command-center/messages";
import type { Head } from "@/lib/command-center/snapshot";
import type { TapKind, Taps } from "@/lib/command-center/taps";
import type { Trade } from "@/lib/command-center/trades";

export type Feed = { v: string; at: string; trades: Trade[]; marks: Record<string, Mark>; heads: Record<string, Head>; messages: Record<string, CommandMessage[]>; about: { id: string; messages: AboutMessage[] } | null; taps: Taps; faces: Record<string, string> };
const POLL_MS = 4_000;
/** With the live connection up, polling only confirms that the worker is still there. */
const POLL_LIVE_MS = 20_000;

/** Polls the feed. `v` is sent back only while the same channels are open, so a new column always loads. */
export function useFeed(channels: string[], about: string | null) {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [failed, setFailed] = useState(false);
  const turn = useRef(0);
  const have = useRef<{ key: string; v: string } | null>(null);
  const key = `channels=${channels.join()}&about=${about ?? ""}`;

  const load = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const v = have.current?.key === key ? have.current.v : "";
      const r = await fetch(`/api/command-center?${key}&v=${v}`);
      if (!r.ok) throw new Error(String(r.status));
      const j = (await r.json()) as Feed & { same?: true };
      // A slow answer to an earlier question must not replace a newer one.
      if (mine !== turn.current) return;
      setFailed(false);
      if (j.same) setFeed((f) => f && { ...f, at: j.at });
      else {
        have.current = { key, v: j.v };
        setFeed((f) => ({ ...j, messages: { ...f?.messages, ...j.messages } }));
      }
    } catch {
      if (mine === turn.current) setFailed(true);
    }
  }, [key]);

  const ask = useRef(load);
  useEffect(() => {
    ask.current = load;
  }, [load]);

  // The server says "something is new" and the page fetches it. The browser reconnects by itself.
  const [live, setLive] = useState(false);
  useEffect(() => {
    const es = new EventSource("/api/command-center/stream");
    es.addEventListener("open", () => setLive(true));
    es.addEventListener("news", () => void ask.current());
    es.onerror = () => setLive(false);
    return () => es.close();
  }, []);

  useEffect(() => {
    void load();
    // Keeps polling in a background tab: that is when the alert sound matters most.
    const t = setInterval(load, live ? POLL_LIVE_MS : POLL_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", load);
    };
  }, [load, live]);

  return { feed, failed, reload: load };
}

export function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** Remembered in this browser. Storage can be blocked, so every access may fail quietly. */
export function useStored<T>(name: string, initial: () => T, valid: (v: unknown) => v is T) {
  const [value, setValue] = useState<T>(initial);
  const [ready, setReady] = useState(false);
  const check = useRef(valid);
  useEffect(() => {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(name) ?? "null");
      if (check.current(v)) setValue(v);
    } catch {
      /* keep the default */
    }
    setReady(true);
  }, [name]);
  const save = useCallback(
    (next: T | ((p: T) => T)) =>
      setValue((p) => {
        const v = typeof next === "function" ? (next as (p: T) => T)(p) : next;
        try {
          localStorage.setItem(name, JSON.stringify(v));
        } catch {
          /* lasts until the page closes */
        }
        return v;
      }),
    [name]
  );
  return [value, save, ready] as const;
}

/** The member's own taps, shown at once and sent in the background. */
export function useTaps(feed: Feed | null) {
  const [mine, setMine] = useState<Record<TapKind, Record<string, boolean>>>({ in: {}, out: {}, like: {} });
  /** Taps the counts from the server don't include yet. */
  const [ahead, setAhead] = useState<Record<string, number>>({});
  useEffect(() => {
    fetch("/api/command-center/taps")
      .then((r) => (r.ok ? r.json() : null))
      .then((j: Record<TapKind, string[]> | null) => {
        const flags = (ids: string[]) => Object.fromEntries(ids.map((x) => [x, true]));
        if (j) setMine({ in: flags(j.in), out: flags(j.out), like: flags(j.like) });
      })
      .catch(() => {});
  }, []);
  const counts = feed?.taps;
  useEffect(() => setAhead({}), [counts]);

  const toggle = useCallback(
    async (kind: TapKind, target: string) => {
      const on = !mine[kind][target];
      const set = (v: boolean, by: number) => {
        setMine((m) => ({ ...m, [kind]: { ...m[kind], [target]: v } }));
        setAhead((a) => ({ ...a, [`${kind}:${target}`]: (a[`${kind}:${target}`] ?? 0) + by }));
      };
      set(on, on ? 1 : -1);
      const ok = await fetch("/api/command-center/taps", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, target, on }) })
        .then((r) => r.ok)
        .catch(() => false);
      if (!ok) set(!on, on ? -1 : 1);
    },
    [mine]
  );
  const is = useCallback((kind: TapKind, target: string) => !!mine[kind][target], [mine]);
  return {
    toggle,
    is,
    count: (kind: TapKind, target: string) => Math.max(0, (counts?.[kind][target] ?? 0) + (ahead[`${kind}:${target}`] ?? 0)),
  };
}
export type TapState = ReturnType<typeof useTaps>;
