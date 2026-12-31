"use client";

import { useCallback, useEffect, useState } from "react";
import { pushSupported } from "@/lib/push-client";
import s from "./CommandCenter.module.css";

const API = "/api/command-center/alerts";
const send = (method: "POST" | "DELETE", body: object) => fetch(API, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.ok, () => false);
const current = async () => (await navigator.serviceWorker.ready).pushManager.getSubscription();
async function subscribe(key: string): Promise<PushSubscription> {
  const { pushManager } = await navigator.serviceWorker.ready;
  const opts = { userVisibleOnly: true, applicationServerKey: key };
  try {
    return await pushManager.subscribe(opts);
  } catch (e) {
    // Signed up before with a different key: a browser holds only one at a time.
    const old = await pushManager.getSubscription();
    if (!old) throw e;
    await old.unsubscribe();
    return pushManager.subscribe(opts);
  }
}
/** iPhones only allow notifications for a site that was added to the Home Screen. */
const needsHomeScreen = () => /iPhone|iPad/.test(navigator.userAgent) && !pushSupported();

/** Notifications on this device. Hidden until the site can send them. */
export function PhoneAlerts({ muted }: { muted: string[] }) {
  const [key, setKey] = useState<string | null>(null);
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [say, setSay] = useState<string | null>(null);

  useEffect(() => {
    if (!pushSupported() && !needsHomeScreen()) return;
    fetch(API)
      .then((r) => (r.ok ? r.json() : null))
      .then(async (j: { key: string | null } | null) => {
        setKey(j?.key ?? null);
        if (j?.key && pushSupported() && Notification.permission === "granted") setOn((await current()) != null);
      })
      .catch(() => {});
  }, []);
  // The bells decide who can reach this device too. Also puts it back if the server lost it.
  const list = muted.join();
  useEffect(() => {
    if (on) void current().then((device) => device && send("POST", { device, muted: list ? list.split(",") : [] })).catch(() => {});
  }, [on, list]);

  const flip = useCallback(async () => {
    setSay(null);
    if (needsHomeScreen()) return setSay("On an iPhone: tap Share, then Add to Home Screen. Open BlackOut from there and turn this on.");
    setBusy(true);
    try {
      if (on) {
        const device = await current();
        if (device) {
          await send("DELETE", { endpoint: device.endpoint });
          await device.unsubscribe();
        }
        setOn(false);
      } else if ((await Notification.requestPermission()) !== "granted") setSay("Notifications are blocked for this site. Allow them in your browser's settings.");
      else if (await send("POST", { device: await subscribe(key!), muted, hello: true })) setOn(true);
      else throw new Error("not saved");
    } catch {
      setSay("That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  }, [key, on, muted]);

  if (!key) return null;
  return (
    <>
      {say && (
        <p className={s.late} role="alert">
          {say}
        </p>
      )}
      <button type="button" className={s.sound} aria-pressed={on} disabled={busy} onClick={() => void flip()}>
        Phone alerts {on ? "on" : "off"}
      </button>
    </>
  );
}
