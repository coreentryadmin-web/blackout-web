import { sharedCacheSetNx, sharedCacheDel } from "@/lib/shared-cache";

export type ClaimAndSendDeps = {
  setNx: typeof sharedCacheSetNx;
  del: typeof sharedCacheDel;
};

const defaultDeps: ClaimAndSendDeps = { setNx: sharedCacheSetNx, del: sharedCacheDel };

export type ClaimAndSendResult<T> =
  | { status: "sent"; result: T }
  | { status: "already_claimed" }
  | { status: "failed" };

/**
 * Atomically claims `key` (Redis `SET NX`) BEFORE running `send`, so that two concurrent
 * callers racing on the SAME dedup key can never both observe "not yet sent" and both run
 * the guarded side effect twice.
 *
 * ROOT CAUSE this replaces: several once-per-key alert/dedup sites (e.g. the GEX regime-alert
 * cron, `src/app/api/cron/gex-alerts/route.ts`) used to do
 *   `const already = await sharedCacheGet(key); if (already) continue; await send(); await
 *   sharedCacheSet(key, ...)`
 * — a classic TOCTOU: the read and the write are two separate round-trips, and `send()` itself
 * is the async gap in between. Two overlapping cron invocations (a manual trigger landing next
 * to a scheduled one, a retried Lambda invocation, two replicas firing the same tick) can both
 * execute the GET before either has executed the SET, so both see "absent" and both go on to
 * run `send()` — a duplicated push/webhook/email send, exactly the failure mode
 * `sharedCacheSetNx`'s own doc comment calls out ("duplicate swing discovery, double-incremented
 * accumulation memory"). This never showed up as a test failure because nothing exercised two
 * overlapping invocations of the same route at once — see this function's own test file for a
 * forced-interleaving reproduction of the double-send under the OLD get-then-set shape.
 *
 * Claim-then-send (rather than send-then-claim) is required for the guarantee: claiming AFTER
 * sending reopens the exact same gap (two callers could both pass the pre-send check before
 * either claims). Claiming BEFORE sending means the loser never calls `send` at all.
 *
 * On a thrown `send`, the claim is released (`del`) so a LATER tick can still retry — preserving
 * the pre-existing "a failed send is retried next cycle" behavior (the old code's catch block
 * skipped the `sharedCacheSet` write entirely on a throw) while still closing the race for the
 * success path, which is the path that actually duplicates a real side effect.
 */
export async function claimAndSendOnce<T>(
  key: string,
  claimValue: unknown,
  ttlSec: number,
  send: () => Promise<T>,
  deps: ClaimAndSendDeps = defaultDeps
): Promise<ClaimAndSendResult<T>> {
  const claimed = await deps.setNx(key, claimValue, ttlSec);
  if (!claimed) return { status: "already_claimed" };

  try {
    const result = await send();
    return { status: "sent", result };
  } catch {
    await deps.del(key).catch(() => undefined);
    return { status: "failed" };
  }
}
