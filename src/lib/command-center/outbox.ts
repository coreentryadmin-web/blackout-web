import { dbQuery } from "@/lib/db";

/**
 * Messages typed on the site wait here until the market-worker posts them to Discord. Only the
 * worker holds the Discord token, so the web servers queue and never talk to Discord themselves.
 */
export type OutboxStatus = "pending" | "sending" | "sent" | "failed";
export type OutboxRow = { id: string; channel_id: string; author_name: string; content: string };
export type OutgoingMessage = { id: string; text: string; failed: boolean; at: string };

let ensured: Promise<void> | null = null;
export function ensureOutbox(): Promise<void> {
  ensured ??= (async () => {
    await dbQuery(`
      CREATE TABLE IF NOT EXISTS command_center_outbox (
        id UUID PRIMARY KEY,
        user_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        author_name TEXT NOT NULL,
        content TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        error TEXT,
        discord_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
    await dbQuery(`CREATE INDEX IF NOT EXISTS command_center_outbox_open_idx ON command_center_outbox (created_at) WHERE status IN ('pending','sending')`);
    await dbQuery(`CREATE INDEX IF NOT EXISTS command_center_outbox_user_idx ON command_center_outbox (user_id, created_at DESC)`);
  })().catch((e) => {
    ensured = null;
    throw e;
  });
  return ensured;
}

export async function recentSendCount(userId: string, seconds: number): Promise<number> {
  await ensureOutbox();
  const r = await dbQuery<{ n: number }>(
    `SELECT count(*)::int AS n FROM command_center_outbox WHERE user_id = $1 AND created_at > now() - ($2::int * interval '1 second')`,
    [userId, seconds]
  );
  return r.rows[0]?.n ?? 0;
}

/** Same id twice (a double tap, a retried request) is one message. */
export async function queueMessage(m: OutboxRow & { user_id: string }): Promise<void> {
  await ensureOutbox();
  await dbQuery(
    `INSERT INTO command_center_outbox (id, user_id, channel_id, author_name, content) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
    [m.id, m.user_id, m.channel_id, m.author_name, m.content]
  );
}

export async function dropFailed(id: string, userId: string): Promise<void> {
  await ensureOutbox();
  await dbQuery(`DELETE FROM command_center_outbox WHERE id = $1 AND user_id = $2 AND status = 'failed'`, [id, userId]);
}

/** The sender's own messages that are not in Discord yet, for the channel they are looking at. */
export async function outgoingFor(userId: string, channelId: string): Promise<OutgoingMessage[]> {
  await ensureOutbox();
  const r = await dbQuery<{ id: string; content: string; status: OutboxStatus; created_at: Date | string }>(
    `SELECT id, content, status, created_at FROM command_center_outbox
      WHERE user_id = $1 AND channel_id = $2 AND status <> 'sent' AND created_at > now() - interval '15 minutes'
      ORDER BY created_at`,
    [userId, channelId]
  );
  return r.rows.map((m) => ({ id: m.id, text: m.content, failed: m.status === "failed", at: new Date(m.created_at).toISOString() }));
}

/** Claim one message. SKIP LOCKED: two workers overlap briefly on every deploy. */
export async function claimNext(): Promise<OutboxRow | null> {
  const r = await dbQuery<OutboxRow>(
    `UPDATE command_center_outbox SET status = 'sending', updated_at = now()
      WHERE id = (SELECT id FROM command_center_outbox WHERE status = 'pending' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id, channel_id, author_name, content`
  );
  return r.rows[0] ?? null;
}

export async function finishMessage(id: string, result: { discordId: string } | { error: string }): Promise<void> {
  const ok = "discordId" in result;
  await dbQuery(`UPDATE command_center_outbox SET status = $2, discord_id = $3, error = $4, updated_at = now() WHERE id = $1`, [
    id,
    ok ? "sent" : "failed",
    ok ? result.discordId : null,
    ok ? null : result.error.slice(0, 300),
  ]);
}

/**
 * A worker that died mid-send may or may not have posted, so its message is marked failed for the
 * sender to judge, never re-sent. Messages nobody picked up in ten minutes are too old to post.
 */
export async function failStale(): Promise<void> {
  await dbQuery(
    `UPDATE command_center_outbox SET status = 'failed', error = 'timed out', updated_at = now()
      WHERE (status = 'sending' AND updated_at < now() - interval '1 minute')
         OR (status = 'pending' AND created_at < now() - interval '10 minutes')`
  );
}
