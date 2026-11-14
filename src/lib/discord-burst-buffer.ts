/**
 * Collapse rapid Discord alerts per ticker into one embed when prints land inside a
 * short rolling window (default 4m). Pure helpers are unit-tested; Redis IO is best-effort.
 */
import { sharedCacheGet, sharedCacheSet, sharedCacheSetNx, sharedCacheDel } from "@/lib/shared-cache";

export type DiscordBurstChannel = "helix" | "darkpool";

export type BurstBufferDeps = {
  get: typeof sharedCacheGet;
  set: typeof sharedCacheSet;
  setNx: typeof sharedCacheSetNx;
  del: typeof sharedCacheDel;
};

const defaultBurstBufferDeps: BurstBufferDeps = {
  get: sharedCacheGet,
  set: sharedCacheSet,
  setNx: sharedCacheSetNx,
  del: sharedCacheDel,
};

export type DiscordBurstBuffer<T> = {
  ticker: string;
  items: T[];
  windowStartMs: number;
  lastAtMs: number;
};

type BurstIndex = { tickers: string[]; updatedAtMs: number };

export function discordBurstWindowSec(): number {
  const raw = Number(process.env.DISCORD_BURST_WINDOW_SEC ?? 240);
  return Number.isFinite(raw) && raw >= 60 && raw <= 600 ? Math.floor(raw) : 240;
}

export function burstBufferKey(channel: DiscordBurstChannel, ticker: string): string {
  return `discord-burst:${channel}:${ticker.trim().toUpperCase()}`;
}

function burstIndexKey(channel: DiscordBurstChannel): string {
  return `discord-burst-index:${channel}`;
}

/** True when the buffer's last item is older than the burst window. */
export function burstWindowExpired(
  buf: DiscordBurstBuffer<unknown>,
  nowMs: number,
  windowSec: number
): boolean {
  return nowMs - buf.lastAtMs > windowSec * 1000;
}

/**
 * Pure ingest — returns items to flush (previous window) and the next buffer state.
 * Caller posts `flush` when non-null; the current item lives in `next` until a later flush.
 */
export function ingestBurstItemPure<T>(
  existing: DiscordBurstBuffer<T> | null,
  ticker: string,
  item: T,
  nowMs: number,
  windowSec: number
): { flush: T[] | null; next: DiscordBurstBuffer<T> } {
  const t = ticker.trim().toUpperCase();
  if (!existing || burstWindowExpired(existing, nowMs, windowSec)) {
    const flush = existing && existing.items.length > 0 ? [...existing.items] : null;
    return {
      flush,
      next: { ticker: t, items: [item], windowStartMs: nowMs, lastAtMs: nowMs },
    };
  }
  const next: DiscordBurstBuffer<T> = {
    ...existing,
    items: [...existing.items, item],
    lastAtMs: nowMs,
  };
  return { flush: null, next };
}

const BURST_MUTEX_TTL_SEC = 5;
const BURST_MUTEX_MAX_WAIT_MS = 500;
const BURST_MUTEX_RETRY_MS = 15;

/**
 * Serializes concurrent read-modify-write cycles against the SAME `mutexKey` — closes a lost-
 * update race `ingestDiscordBurst`/`trackBurstIndex` otherwise have (see their own doc comments).
 *
 * This is a short, best-effort SPIN-WAIT mutex (`sharedCacheSetNx` acquire, `sharedCacheDel`
 * release on a tiny TTL), not a full fenced lock (`leader-lock-fencing.ts`) — that machinery
 * exists to survive a stalled HOLDER past its TTL for a long-lived, singular cluster leadership
 * role; this lock is held for a handful of Redis round trips (a few ms) around a per-ticker/per-
 * channel key, so a short TTL is itself the safety margin, and nothing here needs to outlive a
 * renewal cycle. On sustained contention past `maxWaitMs`, this falls through and runs WITHOUT
 * the lock rather than blocking or dropping the alert — strictly the pre-existing (racy)
 * behavior, never a regression below today's floor.
 */
async function withBurstMutex<T>(
  mutexKey: string,
  fn: () => Promise<T>,
  deps: BurstBufferDeps,
  maxWaitMs = BURST_MUTEX_MAX_WAIT_MS
): Promise<T> {
  const deadline = Date.now() + maxWaitMs;
  for (;;) {
    const acquired = await deps.setNx(mutexKey, 1, BURST_MUTEX_TTL_SEC).catch(() => false);
    if (acquired) {
      try {
        return await fn();
      } finally {
        await deps.del(mutexKey).catch(() => undefined);
      }
    }
    if (Date.now() >= deadline) return fn();
    await new Promise((resolve) => setTimeout(resolve, BURST_MUTEX_RETRY_MS));
  }
}

/**
 * ROOT CAUSE this closes: both the buffer write below and this index update used to be a plain
 * GET-modify-SET — two separate Redis round trips with no atomicity between them. Both call sites
 * (`notifyHelixDiscordFlow`/`flow-persist.ts`'s per-row `void notifyDiscord(event)` fire-and-forget
 * fan-out, and the WS `message` handler feeding `notifyDarkpoolDiscordPrints`) can have two
 * invocations for the SAME ticker genuinely in flight at once — a busy, repeat-hit contract is
 * EXACTLY the case this burst buffer exists to collapse. Two concurrent calls racing on the same
 * key can both read the SAME existing buffer/index, each independently append their own item, and
 * whichever SET lands second silently overwrites the first — a classic lost update: one of the two
 * real alert items is dropped from the buffer and NEVER posted to Discord, with no error anywhere
 * (see this file's test suite for a forced-interleaving reproduction of the drop under the old
 * unlocked shape). Wrapping the whole read-modify-write in `withBurstMutex` serializes same-key
 * callers so the second one always builds its `next` state from the FIRST one's committed write.
 */
async function trackBurstIndex(
  channel: DiscordBurstChannel,
  ticker: string,
  deps: BurstBufferDeps
): Promise<void> {
  const key = burstIndexKey(channel);
  await withBurstMutex(
    `discord-burst-index-lock:${channel}`,
    async () => {
      const idx = (await deps.get<BurstIndex>(key)) ?? { tickers: [], updatedAtMs: 0 };
      const t = ticker.trim().toUpperCase();
      if (!idx.tickers.includes(t)) idx.tickers.push(t);
      idx.updatedAtMs = Date.now();
      await deps.set(key, idx, discordBurstWindowSec() + 360);
    },
    deps
  );
}

/** Push one alert into the per-ticker burst buffer; flush prior window when it rolls. */
export async function ingestDiscordBurst<T>(
  channel: DiscordBurstChannel,
  ticker: string,
  item: T,
  now = new Date(),
  deps: BurstBufferDeps = defaultBurstBufferDeps
): Promise<{ flush: T[] | null }> {
  const windowSec = discordBurstWindowSec();
  const nowMs = now.getTime();
  const bufKey = burstBufferKey(channel, ticker);
  const mutexKey = `discord-burst-lock:${channel}:${ticker.trim().toUpperCase()}`;

  const result = await withBurstMutex(
    mutexKey,
    async () => {
      const existing = await deps.get<DiscordBurstBuffer<T>>(bufKey);
      const { flush, next } = ingestBurstItemPure(existing, ticker, item, nowMs, windowSec);
      await deps.set(bufKey, next, windowSec + 120);
      return { flush };
    },
    deps
  );
  await trackBurstIndex(channel, ticker, deps);
  return result;
}

/** Flush buffers whose window has expired — cron safety net for single-print tails. */
export async function flushStaleDiscordBursts<T>(
  channel: DiscordBurstChannel,
  now = new Date()
): Promise<Array<{ ticker: string; items: T[] }>> {
  const windowSec = discordBurstWindowSec();
  const nowMs = now.getTime();
  const idx = await sharedCacheGet<BurstIndex>(burstIndexKey(channel));
  if (!idx?.tickers.length) return [];

  const out: Array<{ ticker: string; items: T[] }> = [];
  const remaining: string[] = [];

  for (const ticker of idx.tickers) {
    const bufKey = burstBufferKey(channel, ticker);
    const buf = await sharedCacheGet<DiscordBurstBuffer<T>>(bufKey);
    if (!buf?.items.length) continue;
    if (!burstWindowExpired(buf, nowMs, windowSec)) {
      remaining.push(ticker);
      continue;
    }
    out.push({ ticker: buf.ticker, items: [...buf.items] });
    await sharedCacheDel(bufKey);
  }

  if (remaining.length !== idx.tickers.length) {
    await sharedCacheSet(
      burstIndexKey(channel),
      { tickers: remaining, updatedAtMs: nowMs },
      windowSec + 360
    );
  }

  return out;
}
