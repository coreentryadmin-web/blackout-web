import { dbQuery } from "@/lib/db";
import { anthropicVision, COMMENTARY_MODEL } from "@/lib/providers/anthropic";
import { ensureDiscordTables } from "./store";
import { parseRead, type ScreenshotRead } from "./screenshot-parse";

/**
 * Reads screenshots posted in trading channels so NETWORK can answer from trades that were only
 * posted as an image (P&L shots, charts). Haiku vision, newest first, a small batch per minute;
 * each image is read once and the result cached in discord_image_reads.
 */
const TRADING_CHANNELS = "profit|loss|trad|alert|challenge|win|result|play|floor|monkey|kitty|chief";
const PER_CYCLE = 24;
const CONCURRENCY = 4;
const MAX_BYTES = 5_000_000;

const PROMPT = `This image was posted in a stock/options trading Discord.
Reply with ONLY a JSON object, no other text:
{"is_pnl": true|false, "percent": number|null, "dollars": number|null, "outcome": "win"|"loss"|"unknown", "tickers": ["SPX", ...], "summary": "..."}
- is_pnl: true if it is a trading P&L screenshot (broker position, closed trade, or account gain/loss).
- percent: the main gain/loss percent shown (negative for a loss), else null.
- dollars: the main dollar P&L shown (negative for a loss), else null.
- outcome: win if the shown P&L is positive, loss if negative, else unknown.
- tickers: underlying symbols visible (max 3).
- summary: one short line saying what it shows, with contract, entry/exit and result when visible
  (e.g. "AMD 440P 12/20, in 5.30 out 11.00, +107%, +$570"). For a chart or other image, describe it briefly.`;

async function refreshUrls(urls: string[]): Promise<Map<string, string>> {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  const out = new Map<string, string>();
  if (!token || !urls.length) return out;
  const res = await fetch("https://discord.com/api/v10/attachments/refresh-urls", {
    method: "POST",
    headers: { Authorization: `Bot ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ attachment_urls: urls }),
  });
  if (!res.ok) return out;
  const j = (await res.json()) as { refreshed_urls?: { original: string; refreshed: string }[] };
  for (const r of j.refreshed_urls ?? []) out.set(r.original, r.refreshed);
  return out;
}

async function toJpegBase64(url: string): Promise<string | null> {
  const res = await fetch(url);
  if (!res.ok) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES * 4) return null;
  const sharp = (await import("sharp")).default;
  const out = await sharp(buf).resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
  if (out.length > MAX_BYTES) return null;
  return out.toString("base64");
}

let running = false;

/** Read up to PER_CYCLE unread screenshots from the last 60 days. Returns how many were read. */
export async function readScreenshots(): Promise<number> {
  if (running || process.env.DISCORD_SCREENSHOT_READS?.trim() === "0") return 0;
  running = true;
  try {
    await ensureDiscordTables();
    const r = await dbQuery<{ id: string; attachments: { url: string; name: string; content_type?: string }[] }>(
      `SELECT m.id, m.attachments
         FROM discord_messages m
         LEFT JOIN discord_image_reads r ON r.message_id = m.id
        WHERE r.message_id IS NULL
          AND m.created_at >= now() - interval '60 days'
          AND m.channel_name ~* $1
          AND jsonb_array_length(m.attachments) > 0
        ORDER BY m.created_at DESC
        LIMIT $2`,
      [TRADING_CHANNELS, PER_CYCLE]
    );
    const picks = r.rows
      .map((row) => ({ id: row.id, att: row.attachments.find((a) => (a.content_type ?? "").startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(a.name)) }))
      .filter((p) => p.att);
    const nonImage = r.rows.filter((row) => !picks.some((p) => p.id === row.id));
    for (const row of nonImage) {
      await dbQuery(`INSERT INTO discord_image_reads (message_id, read, error) VALUES ($1, NULL, 'no image') ON CONFLICT DO NOTHING`, [row.id]);
    }
    if (!picks.length) return 0;
    const fresh = await refreshUrls(picks.map((p) => p.att!.url)).catch(() => new Map<string, string>());
    let n = 0;
    const readOne = async (p: (typeof picks)[number]) => {
      let read: ScreenshotRead | null = null;
      let error: string | null = null;
      try {
        const b64 = await toJpegBase64(fresh.get(p.att!.url) ?? p.att!.url);
        if (!b64) error = "fetch failed";
        else {
          read = parseRead(await anthropicVision({ base64: b64, mediaType: "image/jpeg" }, PROMPT, 300, { model: COMMENTARY_MODEL, timeoutMs: 30_000, maxRetries: 1 }));
          if (!read) error = "no answer";
        }
      } catch (e) {
        error = e instanceof Error ? e.message.slice(0, 200) : "error";
      }
      await dbQuery(
        `INSERT INTO discord_image_reads (message_id, read, error) VALUES ($1, $2::jsonb, $3)
         ON CONFLICT (message_id) DO UPDATE SET read=EXCLUDED.read, error=EXCLUDED.error, read_at=now()`,
        [p.id, read ? JSON.stringify(read) : null, error]
      );
      if (!read) return;
      n++;
    };
    for (let i = 0; i < picks.length; i += CONCURRENCY) await Promise.all(picks.slice(i, i + CONCURRENCY).map(readOne));
    if (n) console.log(`[discord-index] read ${n}/${picks.length} screenshots`);
    return n;
  } finally {
    running = false;
  }
}
