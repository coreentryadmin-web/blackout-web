"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Mark } from "@/lib/command-center/marks";
import type { AboutMessage } from "@/lib/command-center/about";
import type { CommandMessage } from "@/lib/command-center/messages";
import type { Head } from "@/lib/command-center/snapshot";
import type { Trade } from "@/lib/command-center/trades";

export type Feed = { v: string; at: string; trades: Trade[]; marks: Record<string, Mark>; heads: Record<string, Head>; messages: Record<string, CommandMessage[]>; about: { id: string; messages: AboutMessage[] } | null };
const POLL_MS = 4_000;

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

  useEffect(() => {
    void load();
    // Keeps polling in a background tab: that is when the alert sound matters most.
    const t = setInterval(load, POLL_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", load);
    };
  }, [load]);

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
