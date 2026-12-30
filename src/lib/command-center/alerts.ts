import { dbQuery } from "@/lib/db";
import { sendWebPush, vapidConfigured } from "@/lib/push/send-web-push";
import { sharedCacheSetNx } from "@/lib/shared-cache";
import type { Trade } from "./trades";

/** Who gets a phone notification when a trader opens a trade, minus the traders they muted. */
let ensured: Promise<unknown> | null = null;
function ensure(): Promise<unknown> {
  ensured ??= dbQuery(`
    CREATE TABLE IF NOT EXISTS command_center_alerts (
      user_id TEXT PRIMARY KEY,
      muted TEXT[] NOT NULL DEFAULT '{}',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`).catch((e) => {
    ensured = null;
    throw e;
  });
  return ensured;
}

export async function setAlerts(userId: string, on: boolean, muted: string[]): Promise<void> {
  await ensure();
  if (on)
    await dbQuery(`INSERT INTO command_center_alerts (user_id, muted) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET muted = EXCLUDED.muted, updated_at = now()`, [userId, muted]);
  else await dbQuery(`DELETE FROM command_center_alerts WHERE user_id = $1`, [userId]);
}

export async function hasAlerts(userId: string): Promise<boolean> {
  await ensure();
  return (await dbQuery(`SELECT 1 FROM command_center_alerts WHERE user_id = $1`, [userId])).rows.length > 0;
}

export function alertText(t: Trade): { title: string; body: string; url: string } {
  const name = `${t.ticker} ${t.strike}${t.side === "call" ? "C" : "P"}`;
  const price = t.entry != null ? ` at $${t.entry}` : "";
  const exp = t.expiry ? `, expires ${Number(t.expiry.slice(5, 7))}/${Number(t.expiry.slice(8))}` : "";
  return { title: `${t.trader} bought ${name}`, body: `${t.qty ? `${t.qty} contracts` : "In"}${price}${exp}.${t.note ? ` ${t.note}` : ""}`.slice(0, 220), url: `/command-center?trade=${t.id}` };
}

/** Sends nothing until the site has its push keys (VAPID_PRIVATE_KEY, NEXT_PUBLIC_VAPID_PUBLIC_KEY). */
export async function notifyNewTrades(trades: Trade[], now = Date.now()): Promise<number> {
  const fresh = trades.filter((t) => t.status === "open" && now - Date.parse(t.openedAt) < 5 * 60_000);
  if (!fresh.length || !vapidConfigured()) return 0;
  await ensure();
  let sent = 0;
  for (const t of fresh) {
    // Claimed once for good, so a restart or a hand-over can't send it twice.
    if (!(await sharedCacheSetNx(`command-center:alerted:${t.id}`, 1, 86_400))) continue;
    const to = await dbQuery<{ user_id: string }>(`SELECT user_id FROM command_center_alerts WHERE NOT ($1 = ANY(muted))`, [t.channel_id]);
    const got = await Promise.all(to.rows.map((u) => sendWebPush(alertText(t), { userId: u.user_id })));
    sent += got.reduce((a, g) => a + g.sent, 0);
  }
  return sent;
}
