"use client";

import { useCallback, useEffect, useState } from "react";
import { pushSupported, subscribeToPush } from "@/lib/push-client";
import s from "./CommandCenter.module.css";

const save = (on: boolean, muted: string[]) =>
  fetch("/api/command-center/alerts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on, muted }) }).then((r) => r.ok, () => false);

/** Notifications on this device when a trader opens a trade. Hidden until the site can send them. */
export function PhoneAlerts({ muted }: { muted: string[] }) {
  const [key, setKey] = useState<string | null>(null);
  const [on, setOn] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!pushSupported()) return;
    fetch("/api/command-center/alerts")
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { key: string | null; on: boolean } | null) => {
        setKey(j?.key ?? null);
        setOn(!!j?.on && Notification.permission === "granted");
      })
      .catch(() => {});
  }, []);
  // The bells decide who can reach the phone too.
  const list = muted.join();
  useEffect(() => {
    if (on) void save(true, list ? list.split(",") : []);
  }, [on, list]);

  const flip = useCallback(async () => {
    setProblem(null);
    if (on) {
      if (await save(false, [])) setOn(false);
      return;
    }
    const r = await subscribeToPush(key ?? undefined);
    if (!r.ok) return setProblem(r.reason === "denied" ? "Notifications are blocked for this site in your browser's settings." : "That didn't work. Try again.");
    setOn(true);
  }, [key, on]);

  if (!key) return null;
  return (
    <>
      {problem && (
        <p className={s.late} role="alert">
          {problem}
        </p>
      )}
      <button type="button" className={s.sound} aria-pressed={on} onClick={() => void flip()}>
        Notifications {on ? "on" : "off"}
      </button>
    </>
  );
}
