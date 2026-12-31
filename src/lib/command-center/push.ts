import { dbQuery } from "@/lib/db";

/**
 * Phone alerts for Command Center, kept apart from the site-wide push code on purpose: these have their
 * own keys and their own list of devices. Setting the site-wide VAPID keys would also start other jobs
 * and show other alert switches to every member.
 */
export type Device = { endpoint: string; p256dh: string; auth: string };
export type Push = { title: string; body: string; url: string; tag: string };

/** Null until the site has its keys, and then nothing is offered or sent. */
export function pushKeys(): { pub: string; priv: string } | null {
  const pub = process.env.COMMAND_CENTER_PUSH_PUBLIC_KEY?.trim();
  const priv = process.env.COMMAND_CENTER_PUSH_PRIVATE_KEY?.trim();
  return pub && priv ? { pub, priv } : null;
}

let ensured: Promise<unknown> | null = null;
export function ensureDevices(): Promise<unknown> {
  ensured ??= dbQuery(`
    CREATE TABLE IF NOT EXISTS command_center_devices (
      endpoint TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      muted TEXT[] NOT NULL DEFAULT '{}',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`).catch((e) => {
    ensured = null;
    throw e;
  });
  return ensured;
}

/** The browsers' own push services. Our server posts to this address, so it can't be just any address. */
const HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)$/;
const KEY = /^[A-Za-z0-9_-]{16,200}={0,2}$/;

/** A browser's subscription, or null when it isn't one. */
export function toDevice(v: unknown): Device | null {
  const s = v as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  const { p256dh, auth } = s?.keys ?? {};
  if (typeof s?.endpoint !== "string" || s.endpoint.length > 1_000 || typeof p256dh !== "string" || typeof auth !== "string" || !KEY.test(p256dh) || !KEY.test(auth)) return null;
  try {
    const u = new URL(s.endpoint);
    return u.protocol === "https:" && !u.port && HOSTS.test(u.hostname) ? { endpoint: u.href, p256dh, auth } : null;
  } catch {
    return null;
  }
}

export async function saveDevice(userId: string, d: Device, muted: string[]): Promise<void> {
  await ensureDevices();
  await dbQuery(
    // Another account on the same browser takes the device over; knowing only its address is not enough.
    `INSERT INTO command_center_devices (endpoint, user_id, p256dh, auth, muted) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, muted = EXCLUDED.muted, updated_at = now()
     WHERE command_center_devices.auth = EXCLUDED.auth`,
    [d.endpoint, userId, d.p256dh, d.auth, muted]
  );
}

export async function dropDevice(userId: string, endpoint: string): Promise<void> {
  await ensureDevices();
  await dbQuery(`DELETE FROM command_center_devices WHERE endpoint = $1 AND user_id = $2`, [endpoint, userId]);
}

/** Sends to these devices and forgets the ones that are gone. Returns how many took it. */
export async function push(devices: Device[], p: Push): Promise<number> {
  const keys = pushKeys();
  if (!keys || !devices.length) return 0;
  const { default: web } = await import("web-push");
  const gone: string[] = [];
  let sent = 0;
  const queue = [...devices];
  const run = async () => {
    for (let d = queue.pop(); d; d = queue.pop()) {
      try {
        await web.sendNotification({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, JSON.stringify(p), {
          vapidDetails: { subject: "mailto:ops@blackouttrades.com", publicKey: keys.pub, privateKey: keys.priv },
          // A trade alert that couldn't be delivered in ten minutes is worse than none.
          TTL: 600,
          urgency: "high",
          timeout: 10_000,
        });
        sent++;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) gone.push(d.endpoint);
        else console.warn(`[command-center] phone alert not taken: ${code ?? (e instanceof Error ? e.message : "error")}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(20, queue.length) }, run));
  if (gone.length) await dbQuery(`DELETE FROM command_center_devices WHERE endpoint = ANY($1::text[])`, [gone]).catch(() => {});
  return sent;
}
