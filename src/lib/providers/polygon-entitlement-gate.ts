/**
 * Remembers Massive/Polygon endpoints that answered 403 (plan not entitled) so callers stop
 * spending rate-limiter slots on requests that cannot succeed.
 *
 * Why: the option-trades fan-out issues ~40 sequential /v3/trades calls per reconstruction. On a
 * plan without trades access every one is a 403, and each still waits for a slot in the shared
 * Massive funnel — so chart bars, expected move, GEX etc. queued behind them and SPX Slayer took
 * 5–20s per request (looked frozen). A 403 is a plan problem, not a blip, so one denial closes
 * that endpoint for DENY_TTL_MS; after that we try once again (an upgrade is picked up within
 * minutes, no redeploy).
 */
export const DENY_TTL_MS = 10 * 60_000;

const deniedUntil = new Map<string, number>();

export function isEndpointDenied(endpointKey: string, now = Date.now()): boolean {
  const until = deniedUntil.get(endpointKey);
  if (until === undefined) return false;
  if (now >= until) {
    deniedUntil.delete(endpointKey);
    return false;
  }
  return true;
}

export function noteEndpointStatus(endpointKey: string, status: number, now = Date.now()): void {
  if (status === 403) deniedUntil.set(endpointKey, now + DENY_TTL_MS);
  else if (status >= 200 && status < 300) deniedUntil.delete(endpointKey);
}

/** Test-only. */
export function __resetEntitlementGate(): void {
  deniedUntil.clear();
}
