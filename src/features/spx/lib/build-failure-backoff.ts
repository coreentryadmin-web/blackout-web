/**
 * Failure backoff ("circuit breaker") for an expensive cache builder.
 *
 * WHY (found live 2026-12-16, Railway rehost): buildSpxDesk() fans out to ~15 upstream reads
 * (index snapshots, minute/daily bars, EMAs/SMAs, a market-wide breadth snapshot, news) and only
 * THEN fails when a required read is refused — e.g. Massive `/v3/snapshot/indices` → 403 when
 * the account has no Indices entitlement. withServerCache does not cache failures, so every poll
 * from every open SPX Slayer tab (2–3 req/s per tab) re-ran the whole fan-out: server logs showed
 * "spx-desk ... failed 796 consecutive time(s)". On a single Node replica that pinned the event
 * loop (~0.9 CPU with one viewer), so every other request — including the next page navigation —
 * queued behind it and the app looked frozen.
 *
 * With this wrapper a failed build is retried at most once per `cooldownMs`; calls inside the
 * window throw immediately (cheap), so callers fall through to their existing stale/fallback
 * paths instead of redoing the expensive work. A success clears the cooldown at once, so recovery
 * (e.g. the entitlement being restored) lands within one cooldown window.
 */
export class BuildCoolingDownError extends Error {
  readonly retryInMs: number;
  constructor(label: string, retryInMs: number, readonly cause?: unknown) {
    super(`${label} build cooling down after a recent failure (retry in ${Math.ceil(retryInMs / 1000)}s)`);
    this.name = "BuildCoolingDownError";
    this.retryInMs = retryInMs;
  }
}

export function withFailureBackoff<T>(
  label: string,
  build: () => Promise<T>,
  cooldownMs: number,
  now: () => number = Date.now
): () => Promise<T> {
  let failedAt: number | null = null;
  let lastError: unknown = null;
  return async () => {
    if (failedAt !== null) {
      const elapsed = now() - failedAt;
      if (elapsed < cooldownMs) throw new BuildCoolingDownError(label, cooldownMs - elapsed, lastError);
    }
    try {
      const result = await build();
      failedAt = null;
      lastError = null;
      return result;
    } catch (error) {
      failedAt = now();
      lastError = error;
      throw error;
    }
  };
}
