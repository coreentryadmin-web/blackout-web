"use client";
// Site-wide Runner Hunt pop-ups: while a member has any BLACKOUT page open, a new runner, a 3x and a
// $10 hit each pop once (with a short chime) in the corner. Reads the same members-only endpoint as
// the Runner Hunt panel; a 401/403 (free or signed-out) stops polling for the session.
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { diffRunnerToasts, type RunnerToastEvent, type RunnerToastAlert } from "@/lib/nighthawk/runner-toast-diff";

type Payload = { session_date: string; live: boolean; today: RunnerToastAlert[] };

const LIVE_MS = 20_000;
const IDLE_MS = 120_000;
const SHOW_MS = 15_000;
const MAX_TOASTS = 3;
const MUTE_KEY = "bo:runner-toast-muted";

const money = (n: number) => `$${n.toFixed(2)}`;
const k = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n / 1e3)}K`);
const etTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
const label = (a: RunnerToastAlert) => `${a.underlying} ${Number.isInteger(a.strike) ? a.strike : a.strike.toFixed(1)}${a.side}`;

function readStore(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeStore(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage unavailable — in-memory only */
  }
}

function chime(kind: RunnerToastEvent["kind"]) {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const notes = kind === "hit10" ? [660, 880, 1320] : kind === "tripled" ? [660, 990] : [880, 1175];
    notes.forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = f;
      const t = ctx.currentTime + i * 0.12;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.24);
    });
    setTimeout(() => ctx.close().catch(() => {}), 1200);
  } catch {
    /* autoplay blocked until the page has been tapped — the pop-up still shows */
  }
}

export function RunnerAlertToaster() {
  const [toasts, setToasts] = useState<RunnerToastEvent[]>([]);
  const [muted, setMuted] = useState(false);
  const seen = useRef<Set<string>>(new Set());
  const session = useRef<string | null>(null);
  const first = useRef(true);
  const stopped = useRef(false);
  const mutedRef = useRef(false);

  useEffect(() => {
    mutedRef.current = readStore(MUTE_KEY) === "1";
    setMuted(mutedRef.current);
  }, []);

  const dismiss = useCallback((key: string) => setToasts((t) => t.filter((x) => x.key !== key)), []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let live = false;

    const tick = async () => {
      if (stopped.current) return;
      if (document.visibilityState === "visible") {
        try {
          const res = await fetch("/api/market/nighthawk/runners", { cache: "no-store", credentials: "same-origin" });
          if (res.status === 401 || res.status === 403) {
            stopped.current = true;
            return;
          }
          if (res.ok) {
            const data = (await res.json()) as Payload;
            live = Boolean(data.live);
            const storeKey = `bo:runner-toast-seen:${data.session_date}`;
            if (session.current !== data.session_date) {
              session.current = data.session_date;
              seen.current = new Set((readStore(storeKey) ?? "").split(",").filter(Boolean));
            }
            // First read after the page opens: only pop what fired in the last 3 minutes.
            const { events, newlySeen } = diffRunnerToasts(data.today ?? [], seen.current, Date.now(), first.current ? 3 * 60_000 : 15 * 60_000);
            first.current = false;
            if (newlySeen.length) {
              newlySeen.forEach((key) => seen.current.add(key));
              writeStore(storeKey, [...seen.current].join(","));
            }
            if (events.length) {
              setToasts((t) => [...events.reverse(), ...t].slice(0, MAX_TOASTS));
              if (!mutedRef.current) chime(events[0].kind);
              events.forEach((e) => setTimeout(() => dismiss(e.key), SHOW_MS));
            }
          }
        } catch {
          /* network blip — try again next tick */
        }
      }
      timer = setTimeout(tick, live ? LIVE_MS : IDLE_MS);
    };

    const onVisible = () => {
      if (document.visibilityState === "visible" && timer) {
        clearTimeout(timer);
        void tick();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    void tick();
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [dismiss]);

  const toggleMute = () => {
    mutedRef.current = !mutedRef.current;
    setMuted(mutedRef.current);
    writeStore(MUTE_KEY, mutedRef.current ? "1" : "0");
  };

  if (!toasts.length) return null;
  return (
    <div className="rh-toasts" role="region" aria-label="Runner Hunt alerts" aria-live="polite">
      {toasts.map((t) => {
        const a = t.alert;
        const peak = a.peak_price ?? a.entry_price;
        const mult = a.entry_price > 0 ? peak / a.entry_price : 1;
        return (
          <div key={t.key} className={`rh-toast rh-toast--${t.kind}`}>
            <div className="rh-toast__head">
              <b>{t.kind === "alert" ? "🎯 RUNNER" : t.kind === "hit10" ? "✅ HIT $10" : "🔥 3X"}</b>
              <span>{label(a)} · 0DTE</span>
              <button type="button" className="rh-toast__x" aria-label="Dismiss alert" onClick={() => dismiss(t.key)}>
                ×
              </button>
            </div>
            <p className="rh-toast__body">
              {t.kind === "alert" ? (
                <>
                  Heavy flow at <b>{money(a.entry_price)}</b> · {k(a.flow_premium)} · {a.prints} prints · {etTime(a.alerted_at)} ET
                </>
              ) : (
                <>
                  Flagged <b>{money(a.entry_price)}</b> → traded <b>{money(peak)}</b> · <b>{mult.toFixed(1)}x</b>
                </>
              )}
            </p>
            <div className="rh-toast__foot">
              <Link href="/nighthawk#runner-hunt" onClick={() => dismiss(t.key)}>
                Open Runner Hunt →
              </Link>
              <button type="button" onClick={toggleMute} className="rh-toast__mute">
                {muted ? "Sound off" : "Sound on"}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
