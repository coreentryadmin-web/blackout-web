/** UW API throttle — token bucket, min spacing, in-flight dedup, circuit breaker. */

import { AsyncLocalStorage } from "node:async_hooks";
import { tryClaimHuntUwCall, UwHuntBudgetExhaustedError } from "./uw-hunt-budget";
import {
  rateLimiterEnvNumber,
  computeDegradedLocalRps,
  computeDegradedLocalConcurrency,
  type RateLimiterRedisClient,
  acquireSlidingWindowRedisSlot,
  acquireRedisConcurrencySlot,
  releaseRedisConcurrencySlot,
  ensureProviderBreakerSubscription,
  type BreakerSubscriptionState,
} from "./provider-rate-limiter-shared";
import { QueueBudget, resolveQueueBudgetMs, isQueueTimeout } from "./queue-budget";
import { createCoalescedRequestGroup, type CoalescedRequestGroup } from "./coalesced-abort-group";

export { computeDegradedLocalRps, computeDegradedLocalConcurrency } from "./provider-rate-limiter-shared";

const envNumber = rateLimiterEnvNumber;

/**
 * Ceiling on time spent WAITING to be admitted (see ./queue-budget.ts for why this
 * is the unbounded wait that produced the ALB 504 tail). Read per call rather than
 * captured at module load so the value can be changed by a task-definition env
 * update without a code deploy.
 */
function queueBudgetMs(): number {
  return resolveQueueBudgetMs(process.env.UW_QUEUE_MAX_WAIT_MS);
}

/** Per-process pacing; default 2 rps. Override via UW_MAX_RPS (e.g. lower on the worker
 *  than on web when no Redis-global ceiling is in play). */
const MAX_RPS = envNumber("UW_MAX_RPS", 2);
/** Cluster-wide ceiling when REDIS_URL is set — shared by worker + web app.
 *  Increased from 2 to 4 (2026-10-01) to give headroom for concurrent background crons
 *  (vector-full-state-snapshot every 5min, uw-cache-refresh every 2min, vector-dark-pool-warm
 *  every 10min) without starving live member traffic. Measured 2026-09-28/10-01: vector-dark-pool-warm
 *  hit 0/55 success rate with warmed=0, failed=55 on back-to-back runs due to shared
 *  GLOBAL_MAX_RPS=2 oversubscription. Background sweeps already reserve concurrency slots
 *  via runWithBackgroundUwSweep; increasing RPS headroom from 2→4 closes the rate-limit gap
 *  without additional architectural changes, and stays within the upstream UW provider's
 *  advertised rate capacity. Further increased 4→8 on 2026-10-14 (#FINDINGS 2026-10-14):
 *  8 RTH crons contending for shared ceiling cause queue waits of 10–19s with 4 RPS,
 *  missing scheduled execution windows. Peak aggregate load ~2 RPS; 8 RPS provides 2× headroom
 *  without affecting upstream (UW has no rate limit on this flow).
 */
const GLOBAL_MAX_RPS = envNumber("UW_GLOBAL_MAX_RPS", 8);
/** Live replica count of this service — divides the global budget across replicas on Redis loss. */
const REPLICA_COUNT = Math.max(1, Math.floor(envNumber("REPLICA_COUNT", 1)));

/** Below this, admission was effectively uncontended — not worth a log line. */
const QUEUE_WAIT_LOG_THRESHOLD_MS = 500;

/**
 * Per-replica RPS the local bucket may sustain when the Redis global ceiling is UNAVAILABLE.
 * With Redis up, the atomic Lua ceiling is the real cluster cap and the local bucket is just a
 * smoother (full MAX_RPS, so a busy replica can use the whole budget when peers are idle). With
 * Redis DOWN (fail-open) the local bucket is the ONLY cap, so N replicas each pacing at MAX_RPS
 * would emit N*MAX_RPS and breach the hard UW ceiling (deep-dive gap #1). Dividing GLOBAL/ N gives
 * an EXACT cluster cap of GLOBAL_MAX_RPS. Fractional on purpose: clamping floor(2/3)→1 would breach
 * at N>2, and a true floor(2/3)=0 would starve. The 0.1 guard only protects a misconfigured-high
 * REPLICA_COUNT from total starvation; for realistic N (≤~20) the cluster cap stays exact.
 */
const DEGRADED_LOCAL_RPS = computeDegradedLocalRps(GLOBAL_MAX_RPS, REPLICA_COUNT);
/** UW Advanced hard limit: 3 concurrent REST calls per API key cluster-wide. */
const GLOBAL_MAX_CONCURRENCY = Math.max(1, Math.floor(envNumber("UW_GLOBAL_MAX_CONCURRENCY", 2)));
const DEGRADED_LOCAL_CONCURRENCY = computeDegradedLocalConcurrency(
  GLOBAL_MAX_CONCURRENCY,
  REPLICA_COUNT
);
const MAX_CONCURRENCY = Math.max(1, Math.floor(envNumber("UW_MAX_CONCURRENCY", 3)));
const UW_CONCURRENCY_REDIS_KEY = "blackout:uw:concurrency";
const MIN_SPACING_MS = Math.max(0, Math.floor(envNumber("UW_MIN_SPACING_MS", 300)));
const CIRCUIT_429_THRESHOLD = Math.max(3, Math.floor(envNumber("UW_CIRCUIT_429_THRESHOLD", 8)));
const CIRCUIT_PAUSE_MS = Math.max(10_000, Math.floor(envNumber("UW_CIRCUIT_PAUSE_MS", 45_000)));

const SUMMARY_WINDOW_MS = 60_000;

let tokens = MAX_RPS;
let lastRefillMs = Date.now();
let lastStartMs = 0;
let inFlight = 0;
let redisConcurrencyHeld = false;

/**
 * Background-sweep concurrency reservation.
 *
 * THE PROBLEM (measured live 2026-09-03, RTH). vector-full-state-snapshot,
 * vector-dark-pool-warm, bie-full-state-snapshot and vector-pick-sweep each already carry an
 * overlap guard (sharedCacheSetNx) that stops a SECOND instance of the SAME cron from running
 * concurrently — but a single, non-overlapping run of any one of them still fans out across the
 * whole universe (55-84 tickers) and can occupy the shared cluster-wide UW concurrency ceiling
 * (GLOBAL_MAX_CONCURRENCY, as few as 2 slots total) continuously for 90-286s
 * (`elapsed=` in CloudWatch: vector-dark-pool-warm 286328ms/160405ms, vector-pick-sweep
 * 169393ms/150666ms, vector-full-state-snapshot 133578ms/116319ms/90026ms, all with
 * budgetHit=true, i.e. no overlap). With only 2 global slots and a background sweep racing a
 * live member's dark-pool/flow fetch for the SAME slots, the live request can queue for the
 * whole `queueBudgetMs` window or lose the race outright. Same-window ALB TargetResponseTime
 * (blackout-production-app target group) read Max ~115-119s (near the ALB's 120s idle timeout)
 * and p99 11-39s, repeatedly, across 8+ separate 5-minute windows in one RTH session
 * (2026-09-03) — this is the SAME symptom three separate prior fixes in this file's history
 * already diagnosed and treated with an overlap guard (see vector-pick-sweep/route.ts's own
 * 2026-09-01/09-03 comments), but the overlap guard only prevents a SECOND instance of the SAME
 * cron — it does nothing for a single run's own multi-minute hold on the shared ceiling.
 *
 * THE FIX. A caller running inside `runWithBackgroundUwSweep` has its view of the UW
 * concurrency ceiling reduced by exactly one slot (floor 1) — on BOTH paths: the cluster-wide
 * Redis semaphore (`acquireGlobalRedisConcurrencySlot`, the real ceiling whenever Redis is up)
 * and the per-replica local fallback (`effectiveMaxConcurrency`, the only ceiling when Redis is
 * down). Both callers still increment/decrement the SAME shared counter — this only changes the
 * LIMIT a background-tagged caller compares its own admission against, so live/foreground
 * traffic (which always checks against the FULL ceiling) is completely unaffected and can still
 * fill every slot; a bulk sweep simply can never claim the LAST slot for itself, guaranteeing at
 * least one slot stays reachable for live traffic even while a multi-minute sweep is mid-run.
 * AsyncLocalStorage (not a threaded parameter) because these sweeps call many layers deep into
 * shared library code (computeVectorFullState, buildBieFullState, warmVectorDarkPool, ...) that
 * cannot practically be threaded with an explicit flag — mirrors the existing hunt-budget
 * pattern in ./uw-hunt-budget.ts, which solved the analogous problem for Night Hawk hunts via
 * the same mechanism (that module's own header explains why crons were deliberately EXEMPTED
 * from ITS gate: "off-peak, trusted, they ARE the warmers" — an assumption that does not hold
 * for these four crons, which run continuously THROUGHOUT RTH by design, not off-peak).
 */
const backgroundUwSweepStore = new AsyncLocalStorage<true>();

/**
 * Run `fn` tagged as a bulk background sweep rather than live/foreground member traffic — see
 * the block comment above. Use for whole-universe cron sweeps (vector-full-state-snapshot,
 * vector-dark-pool-warm, bie-full-state-snapshot, vector-pick-sweep); do NOT use for a live
 * per-request code path, which must always compete for the full ceiling.
 */
export function runWithBackgroundUwSweep<T>(fn: () => Promise<T>): Promise<T> {
  return backgroundUwSweepStore.run(true, fn);
}

/** True while executing inside `runWithBackgroundUwSweep`. */
function isBackgroundUwSweep(): boolean {
  return backgroundUwSweepStore.getStore() === true;
}

/**
 * Reserve one concurrency slot for live traffic when the caller is a tagged background sweep
 * (exported so the reservation math + AsyncLocalStorage isolation are unit-testable directly,
 * without needing to mock Redis or the local token bucket).
 */
export function reserveForLiveTraffic(ceiling: number): number {
  return isBackgroundUwSweep() ? Math.max(1, ceiling - 1) : ceiling;
}

let circuitOpenUntil = 0;
let recent429Timestamps: number[] = [];
let rateLimitSummaryCount = 0;
let rateLimitSummaryWindowStart = Date.now();

/** Pub/sub channel a replica uses to broadcast its breaker trip to peers. */
const BREAKER_CHANNEL = "blackout:uw:breaker";
/**
 * Largest future a peer's breaker trip may push our pause to. A poisoned/buggy peer
 * publishing openUntil = year 3000 must NOT wedge this replica open forever, so we
 * clamp to a few normal pause windows ahead of local now.
 */
const BREAKER_MAX_FUTURE_MS = CIRCUIT_PAUSE_MS * 3;
const breakerSubState: BreakerSubscriptionState = { subscribed: false };

/**
 * Pure merge: given the current breaker deadline, a peer-published openUntil, the
 * current clock, and the max future window, return the new deadline. Idempotent
 * (Math.max) so a replica receiving its own trip is harmless — no INSTANCE_ID needed.
 * Clamps any peer value beyond now+maxFutureMs (poison guard) and ignores non-finite
 * / past values (returns current unchanged).
 */
export function mergeBreakerOpenUntil(
  current: number,
  peerOpenUntil: number,
  now: number,
  maxFutureMs: number = BREAKER_MAX_FUTURE_MS
): number {
  if (!Number.isFinite(peerOpenUntil) || peerOpenUntil <= now) return current;
  const clamped = Math.min(peerOpenUntil, now + maxFutureMs);
  return Math.max(current, clamped);
}

/**
 * Lazy, once-per-process passive subscriber: a peer's trip extends our pause.
 * redis-pubsub is DYNAMICALLY imported (no static @/ dep — keeps this module + its unit
 * tests alias-free, mirrors getSharedRedis) and no-ops with no Redis (local-only breaker).
 */
function ensureBreakerSubscription(): void {
  ensureProviderBreakerSubscription(breakerSubState, BREAKER_CHANNEL, (peer) => {
    circuitOpenUntil = mergeBreakerOpenUntil(circuitOpenUntil, peer, Date.now());
  });
}

const coalescedInflight = new Map<string, CoalescedRequestGroup<unknown>>();

type RedisClient = RateLimiterRedisClient;

let sharedRedis: RedisClient | null = null;
let sharedRedisFailedAt = 0;
const SHARED_REDIS_RETRY_BACKOFF_MS = 30_000;

/**
 * Fire-ONCE latch for the "Redis ceiling degraded" ops alert. The cluster-wide UW limiter loses its
 * authoritative Redis ceiling when sharedRedisFailedAt is armed; previously that degraded flag lived
 * ONLY in /api/admin/health JSON and never alerted (audit #8/#78). We page ops exactly once on the
 * transition INTO the degraded state (not per hot-path call) and re-arm the latch on recovery so a
 * later re-degrade alerts again. Multi-replica only matters here: REPLICA_COUNT must be set or the
 * cluster can overshoot the upstream UW ceiling while degraded.
 */
let redisDegradedAlerted = false;

/** Page ops once when the limiter enters the degraded (no-Redis-ceiling) state. Fire-and-forget via a
 *  lazy dynamic import (keeps this module's alias-free unit-test purity, mirrors the breaker pub/sub).
 *  No-ops while already latched; re-armed by clearAlertOnRedisRecovery() on the next healthy slot. */
function alertRedisDegradedOnce(): void {
  if (redisDegradedAlerted) return;
  redisDegradedAlerted = true;
  // Only meaningful as a hard overshoot risk when we actually divide the budget (N>1). A single
  // replica on local pacing IS the whole cluster, so full MAX_RPS is correct and not an alert.
  if (REPLICA_COUNT <= 1) return;
  void import("@/features/spx/lib/spx-play-notify")
    .then(({ notifyOpsDiscord }) =>
      notifyOpsDiscord({
        title: "UW rate-limiter DEGRADED — Redis ceiling unavailable",
        body:
          `The cluster-wide UW Redis ceiling is unreachable, so each replica fell back to per-replica ` +
          `pacing (${DEGRADED_LOCAL_RPS.toFixed(2)} rps, REPLICA_COUNT=${REPLICA_COUNT}). If REPLICA_COUNT ` +
          `is unset/stale the cluster can overshoot the upstream UW cap. Auto-retries every ` +
          `${Math.round(SHARED_REDIS_RETRY_BACKOFF_MS / 1000)}s; this alerts once until Redis recovers.`,
        severity: "warning",
      })
    )
    .catch(() => {
      redisDegradedAlerted = false; // alert never delivered — allow a later retry
    });
}

/** Re-arm the once-latch when the Redis ceiling comes back, so a future re-degrade alerts again. */
function clearAlertOnRedisRecovery(): void {
  redisDegradedAlerted = false;
}

async function getSharedRedis(): Promise<RedisClient | null> {
  // Backoff, not a permanent kill-switch: after a Redis blip the cluster-wide UW limiter
  // retries once the window elapses instead of degrading to local-only pacing forever.
  if (sharedRedisFailedAt && Date.now() - sharedRedisFailedAt < SHARED_REDIS_RETRY_BACKOFF_MS) {
    return null;
  }
  const url = process.env.REDIS_URL?.trim();
  if (!url) return null;
  if (sharedRedis) return sharedRedis;

  try {
    const { makeRedis } = await import("../make-redis");
    const client = await makeRedis("uw-rate-limiter", url, { maxRetriesPerRequest: 1 });
    sharedRedis = client as unknown as RedisClient;
    sharedRedisFailedAt = 0; // clear failure on success
    clearAlertOnRedisRecovery(); // Redis ceiling restored → re-arm the degraded once-latch
    return sharedRedis;
  } catch {
    sharedRedisFailedAt = Date.now();
    alertRedisDegradedOnce(); // page ops once on the transition into the degraded state
    return null;
  }
}

/** True when the Redis global ceiling is currently active (REDIS_URL set, not in failure backoff). */
function redisGlobalActive(): boolean {
  return (
    Boolean(process.env.REDIS_URL?.trim()) &&
    !(sharedRedisFailedAt && Date.now() - sharedRedisFailedAt < SHARED_REDIS_RETRY_BACKOFF_MS)
  );
}

/**
 * Effective local token-bucket rate. Redis ceiling healthy → full per-process MAX_RPS (the Lua
 * ceiling is the real cap). Redis down → the local bucket is the only cap, so it drops to the
 * per-replica DEGRADED_LOCAL_RPS so the cluster sum can never exceed GLOBAL_MAX_RPS (gap #1).
 */
function effectiveMaxRps(): number {
  return redisGlobalActive() ? MAX_RPS : DEGRADED_LOCAL_RPS;
}

/** Per-replica in-flight cap — Redis semaphore is the cluster gate when healthy. */
function effectiveMaxConcurrency(): number {
  const cap = redisGlobalActive() ? MAX_CONCURRENCY : DEGRADED_LOCAL_CONCURRENCY;
  return reserveForLiveTraffic(cap);
}

function refillTokens(): void {
  const now = Date.now();
  const elapsedSec = (now - lastRefillMs) / 1000;
  if (elapsedSec <= 0) return;
  const rate = effectiveMaxRps();
  // Burst capacity is >=1 so a call can always eventually admit even when the sustained rate is
  // fractional (e.g. 2 RPS / 3 replicas = 0.67); the refill RATE is what paces the long run.
  const capacity = Math.max(1, rate);
  tokens = Math.min(capacity, tokens + elapsedSec * rate);
  lastRefillMs = now;
}

function waitMsForToken(): number {
  refillTokens();
  if (tokens >= 1) return 0;
  const rate = effectiveMaxRps();
  const deficit = 1 - tokens;
  return Math.max(25, Math.ceil((deficit / rate) * 1000));
}

async function acquireGlobalRedisConcurrencySlot(): Promise<boolean> {
  const client = await getSharedRedis();
  if (!client) return true;

  try {
    return await acquireRedisConcurrencySlot(
      client,
      UW_CONCURRENCY_REDIS_KEY,
      reserveForLiveTraffic(GLOBAL_MAX_CONCURRENCY)
    );
  } catch {
    sharedRedisFailedAt = Date.now();
    alertRedisDegradedOnce();
    const dead = sharedRedis;
    sharedRedis = null;
    try {
      dead?.disconnect();
    } catch {
      /* ignore */
    }
    console.warn(
      `[uw] Redis concurrency semaphore unavailable — degraded to ${DEGRADED_LOCAL_CONCURRENCY} in-flight per replica (REPLICA_COUNT=${REPLICA_COUNT}).`
    );
    return true;
  }
}

async function acquireGlobalRedisSlot(): Promise<boolean> {
  const client = await getSharedRedis();
  if (!client) return true;

  try {
    // reserveForLiveTraffic mirrors the concurrency reservation below (see the block comment on
    // backgroundUwSweepStore): a background-sweep-tagged caller compares the SAME shared sliding-
    // window counter against a ceiling reduced by one, so it can never claim the last RPS unit —
    // live traffic (which always checks the full GLOBAL_MAX_RPS) can still take it. Added
    // 2026-09-09 after a live incident where queue waits blew the 20s admission budget specifically
    // at THIS stage ("waited 20001ms of 20000ms" logged as global_rps, not global_concurrency) —
    // the concurrency-only reservation from the original fix didn't help because UW's RPS ceiling
    // (GLOBAL_MAX_RPS, default 2) is low enough to be the real bottleneck on its own, independent
    // of concurrency. Polygon's equivalent limiter has no analogous gap: its GLOBAL_MAX_RPS
    // defaults to 150, so RPS-level contention was never the binding constraint there.
    return await acquireSlidingWindowRedisSlot(client, "blackout:uw:rps", reserveForLiveTraffic(GLOBAL_MAX_RPS));
  } catch {
    // Redis died mid-session: arm the backoff so getSharedRedis() falls back to
    // local-only pacing for SHARED_REDIS_RETRY_BACKOFF_MS instead of awaiting a
    // dead client on every hot-path call. Tear down the old client (ioredis would
    // otherwise keep auto-reconnecting in the background).
    sharedRedisFailedAt = Date.now();
    alertRedisDegradedOnce(); // page ops once on the transition into the degraded state
    const dead = sharedRedis;
    sharedRedis = null;
    try { dead?.disconnect(); } catch { /* ignore */ }
    // Degraded mode: the global ceiling is gone, so the local bucket now paces at the per-replica
    // DEGRADED_LOCAL_RPS budget. REPLICA_COUNT MUST be set for N>1 or the cluster can still
    // overshoot. Logged ~once per backoff window (not per call) since getSharedRedis short-circuits.
    console.warn(
      `[uw] Redis ceiling unavailable — degraded to per-replica pacing ${DEGRADED_LOCAL_RPS.toFixed(
        2
      )} rps (REPLICA_COUNT=${REPLICA_COUNT}). Set REPLICA_COUNT to the live replica count.`
    );
    return true;
  }
}

/** DOMException a caller sees when its own signal aborts while queued for admission —
 *  distinct from RateLimiterQueueTimeoutError (the budget itself expiring). */
function abortedWhileQueuedError(signal: AbortSignal): DOMException {
  return signal.reason instanceof DOMException
    ? signal.reason
    : new DOMException("Aborted while waiting for UW admission", "AbortError");
}

/**
 * Sleep that resolves early — REJECTING, not silently resolving — the instant `signal`
 * aborts, instead of only being checked at the top of the NEXT loop iteration. This is
 * what makes every polling loop below abort-aware to within one microtask, rather than
 * bounded by whatever sleep duration that loop happens to be mid-wait on (up to 500ms in
 * `waitForCircuit`, up to 50ms in `acquireLocalSlot`) — see
 * uw-rate-limiter-abort-latency.test.ts for the deterministic bound this gives.
 */
function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortedWhileQueuedError(signal));
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(abortedWhileQueuedError(signal!));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function waitForCircuit(budget: QueueBudget, signal?: AbortSignal): Promise<void> {
  for (;;) {
    if (signal?.aborted) throw abortedWhileQueuedError(signal);
    const now = Date.now();
    if (now >= circuitOpenUntil) return;
    // Bounded: the breaker pause is measured in tens of seconds, so an unbudgeted
    // wait here alone could burn most of the ALB's 120s before the fetch timeout
    // in trackedFetch even begins to count.
    budget.assertWithinBudget("circuit");
    await sleepAbortable(budget.clampSleepMs(Math.min(500, circuitOpenUntil - now)), signal);
  }
}

async function waitMinSpacing(signal?: AbortSignal): Promise<void> {
  if (MIN_SPACING_MS <= 0) return;
  const now = Date.now();
  const wait = MIN_SPACING_MS - (now - lastStartMs);
  if (wait > 0) await sleepAbortable(wait, signal);
  lastStartMs = Date.now();
}

async function acquireLocalSlot(budget: QueueBudget, signal?: AbortSignal): Promise<void> {
  const concurrencyCap = effectiveMaxConcurrency();
  for (;;) {
    if (signal?.aborted) throw abortedWhileQueuedError(signal);
    // Checked BEFORE the admission test, never after reserving, so a caller that
    // would have been admitted this iteration still is -- the budget only ever
    // truncates waiting, never a successful acquisition.
    budget.assertWithinBudget("local_slot");
    refillTokens();
    if (inFlight < concurrencyCap && tokens >= 1) {
      // Reserve the slot synchronously BEFORE pacing so no concurrent acquirer can
      // observe the un-consumed token/concurrency across the await and overshoot MAX_RPS.
      tokens -= 1;
      inFlight += 1;
      try {
        await waitMinSpacing(signal);
      } catch (err) {
        // Release concurrency on failure; do NOT refund the token (rate budget is
        // consumed per admitted call, mirroring releaseSlot which never refunds tokens).
        inFlight = Math.max(0, inFlight - 1);
        throw err;
      }
      return;
    }
    const delay = inFlight >= concurrencyCap ? 50 : waitMsForToken();
    await sleepAbortable(budget.clampSleepMs(delay), signal);
  }
}

/**
 * BOUNDED (2026-08-06): admission is capped by a single QueueBudget spanning the WHOLE
 * sequence (breaker wait + global rps spin + global concurrency spin + local bucket spin),
 * rather than per-stage -- a per-stage budget would let a caller starve for an unbounded
 * total while each individual stage stayed "within budget".
 *
 * Previously every one of those stages was a `for (;;)` with no overall deadline. Because
 * `AbortSignal.timeout` in trackedFetch only starts counting once fetch() is called, time
 * parked here was invisible to every other timeout in the stack, and the ALB's 120s
 * idle_timeout was what finally ended the request -- as a 504. See ./queue-budget.ts.
 *
 * On the uncontended path this adds one Date.now() and changes nothing.
 *
 * Returns the total ms spent waiting to be admitted (0 on the uncontended path) --
 * `throttleUw` logs this when it crosses `QUEUE_WAIT_LOG_THRESHOLD_MS`, tagged with
 * whether the caller was a background sweep. Before this, a request that queued for
 * 15s and then SUCCEEDED left no trace anywhere: `RateLimiterQueueTimeoutError` is
 * only thrown once the budget is fully EXHAUSTED, so the entire admitted-but-slow
 * middle of the distribution was invisible to CloudWatch Logs -- the only observable
 * signal was `maybeFlushRateLimitSummary`'s 429 count, which says nothing about how
 * long a caller waited for a slot. Found investigating a live `/vector` contract-picks
 * timeout (RUN-LOG.md, 2026-09-04 19:19 UTC entry) traced to this same limiter with no
 * way to confirm from logs alone whether queueing (this) or the upstream fetch itself
 * was the slow part.
 *
 * @throws {RateLimiterQueueTimeoutError} when the queue budget is exhausted.
 * @throws {DOMException} named "AbortError" when `signal` fires while still queued —
 *   checked at the top of every loop iteration AND races every sleep inside them
 *   (`sleepAbortable`), so cancellation latency is bounded by microtask scheduling,
 *   not by whichever loop's sleep interval happens to be in flight.
 */
async function acquireSlot(signal?: AbortSignal): Promise<number> {
  ensureBreakerSubscription();
  if (signal?.aborted) throw abortedWhileQueuedError(signal);
  const budget = new QueueBudget("unusual_whales", queueBudgetMs());
  await waitForCircuit(budget, signal);
  if (process.env.REDIS_URL?.trim()) {
    for (;;) {
      if (signal?.aborted) throw abortedWhileQueuedError(signal);
      if (!(await acquireGlobalRedisSlot())) {
        budget.assertWithinBudget("global_rps");
        await sleepAbortable(budget.clampSleepMs(40), signal);
        continue;
      }
      if (!(await acquireGlobalRedisConcurrencySlot())) {
        budget.assertWithinBudget("global_concurrency");
        await sleepAbortable(budget.clampSleepMs(40), signal);
        continue;
      }
      redisConcurrencyHeld = true;
      try {
        await acquireLocalSlot(budget, signal);
      } catch (err) {
        // The cluster concurrency slot is already HELD at this point, but callers
        // only run their `finally { releaseSlot() }` after acquireSlot RESOLVES --
        // so a throw from here would leak the Redis slot permanently and shrink the
        // cluster's effective concurrency by one on every timeout. Release just the
        // Redis half (inFlight was never incremented, so releaseSlot's decrement
        // would be wrong here).
        releaseGlobalConcurrencyOnly();
        throw err;
      }
      return budget.waitedMs();
    }
  }
  await acquireLocalSlot(budget, signal);
  return budget.waitedMs();
}

/**
 * Release ONLY the cluster concurrency slot, without touching the local `inFlight`
 * counter. Used on the acquire-failure path, where the Redis slot was taken but the
 * local slot never was.
 */
function releaseGlobalConcurrencyOnly(): void {
  if (!redisConcurrencyHeld) return;
  redisConcurrencyHeld = false;
  void getSharedRedis()
    .then((client) => {
      if (!client) return;
      return releaseRedisConcurrencySlot(client, UW_CONCURRENCY_REDIS_KEY);
    })
    .catch(() => {});
}

function releaseSlot(): void {
  inFlight = Math.max(0, inFlight - 1);
  if (!redisConcurrencyHeld) return;
  redisConcurrencyHeld = false;
  void getSharedRedis()
    .then((client) => {
      if (!client) return;
      return releaseRedisConcurrencySlot(client, UW_CONCURRENCY_REDIS_KEY);
    })
    .catch(() => {});
}

function maybeFlushRateLimitSummary(now: number): void {
  if (now - rateLimitSummaryWindowStart < SUMMARY_WINDOW_MS) return;
  if (rateLimitSummaryCount > 0) {
    console.warn(`[uw] ${rateLimitSummaryCount} rate-limited endpoints in last 60s`);
  }
  rateLimitSummaryCount = 0;
  rateLimitSummaryWindowStart = now;
}

/** Stable cache/dedup key for a UW GET. */
export function buildUwRequestKey(path: string, params: Record<string, string | number | string[]> = {}): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) qs.set(k, String(v)); // a list joins with commas
  const sorted = Array.from(qs.entries()).sort(([a], [b]) => a.localeCompare(b));
  const q = new URLSearchParams(sorted).toString();
  return q ? `${path}?${q}` : path;
}

/** True while circuit breaker is pausing new UW HTTP calls. */
export function isUwCircuitOpen(): boolean {
  return Date.now() < circuitOpenUntil;
}

/** Record a 429 — may open circuit breaker and aggregate log summary. */
export function noteUw429(_path?: string): void {
  const now = Date.now();
  recent429Timestamps = recent429Timestamps.filter((t) => now - t < SUMMARY_WINDOW_MS);
  recent429Timestamps.push(now);
  rateLimitSummaryCount += 1;

  if (recent429Timestamps.length >= CIRCUIT_429_THRESHOLD && now >= circuitOpenUntil) {
    circuitOpenUntil = now + CIRCUIT_PAUSE_MS;
    // Broadcast ONLY on the rare trip (never per call). Fire-and-forget via a lazy
    // dynamic import; peers Math.max-merge it to extend their own pause. No-ops with no
    // Redis (local-only breaker exactly as today).
    void import("@/lib/redis-pubsub")
      .then(({ redisPublish }) => redisPublish(BREAKER_CHANNEL, JSON.stringify({ openUntil: circuitOpenUntil })))
      .catch(() => {});
    console.warn(
      `[uw] circuit breaker open ${Math.round(CIRCUIT_PAUSE_MS / 1000)}s (${recent429Timestamps.length} 429s in 60s)`
    );
  }
  maybeFlushRateLimitSummary(now);
}

// Test-only: clear breaker state between cases (module state persists across a test
// file). Not used in production code.
export function resetUwCircuitForTest(): void {
  circuitOpenUntil = 0;
  recent429Timestamps = [];
  rateLimitSummaryCount = 0;
  breakerSubState.subscribed = false;
}

/**
 * Pure formatter for the queue-wait log line — separated from `throttleUw` so the threshold
 * and tagging logic are unit-testable without simulating real rate-limiter contention. Returns
 * `null` when the wait was under threshold (the common, uncontended case — not worth a log line).
 */
export function formatQueueWaitLog(waitedMs: number, isBackgroundSweep: boolean): string | null {
  if (waitedMs < QUEUE_WAIT_LOG_THRESHOLD_MS) return null;
  // Background-tagged sweeps (vector-pick-sweep, vector-dark-pool-warm, etc.) are EXPECTED to
  // queue behind live traffic by design (runWithBackgroundUwSweep reserves them the smaller
  // ceiling) — tagging which side of that split a slow admission fell on is the whole point of
  // this log line, so a live-traffic wait and a background-sweep wait are never conflated when
  // reading it back.
  return `[uw] queue wait ${waitedMs}ms${isBackgroundSweep ? " (background sweep)" : ""}`;
}

/**
 * Rolling window for detecting a SUSTAINED queue-timeout surge — a real-demand-exceeds-
 * GLOBAL_MAX_RPS condition, not the occasional expected burst timeout. MARKET-OPEN-VALIDATION.md's
 * 2026-09-08 13:32-14:08 UTC incident found this had NO alert anywhere: `RateLimiterQueueTimeoutError`
 * (queue-budget.ts) was thrown, correctly, but only ever propagated to the caller — a 37+-minute,
 * platform-wide degradation was invisible to Discord ops the entire time it was measured, because
 * the only existing UW alert (`alertRedisDegradedOnce` below) fires on a DIFFERENT condition (the
 * Redis ceiling itself becoming unreachable) — the limiter can be working exactly as designed,
 * against a healthy Redis ceiling, and still be dropping most callers because GLOBAL_MAX_RPS is too
 * small for current demand, with nothing paging ops about it.
 */
const QUEUE_TIMEOUT_ALERT_WINDOW_MS = 60_000;
/** Timeouts within the window before paging — a single timeout is normal, expected burst
 *  behavior (see queue-budget.ts's own "never page on an isolated timeout" framing) and must
 *  never alert on its own. */
const QUEUE_TIMEOUT_ALERT_THRESHOLD = 5;

let queueTimeoutTimestamps: number[] = [];
let queueTimeoutAlerted = false;

/** Pure: drop timestamps outside the window. Separated so the threshold logic is unit-testable
 *  without a real clock or simulated rate-limiter contention — mirrors formatQueueWaitLog's own
 *  "pure formatter, testable in isolation" split above. */
export function pruneQueueTimeoutWindow(
  timestamps: readonly number[],
  nowMs: number,
  windowMs: number = QUEUE_TIMEOUT_ALERT_WINDOW_MS
): number[] {
  return timestamps.filter((t) => nowMs - t < windowMs);
}

/** True once the sustained-surge alert is latched (paged, not yet re-armed). Exported for tests
 *  only — production callers never need to branch on this themselves. */
export function isQueueTimeoutAlertLatched(): boolean {
  return queueTimeoutAlerted;
}

/** Test-only reset of the rolling window + latch (mirrors resetUwCircuitForTest below). */
export function resetQueueTimeoutAlertForTest(): void {
  queueTimeoutTimestamps = [];
  queueTimeoutAlerted = false;
}

/** Page ops once when the rolling queue-timeout count crosses the sustained-surge threshold.
 *  Fire-once latch, same shape as alertRedisDegradedOnce: pages once on the transition INTO
 *  surge, then stays silent (even as more timeouts arrive) until noteQueueAdmissionRecoveryForAlert
 *  observes the rolling count has dropped back under threshold. */
function alertQueueTimeoutSurgeOnce(countInWindow: number): void {
  if (queueTimeoutAlerted) return;
  queueTimeoutAlerted = true;
  void import("@/features/spx/lib/spx-play-notify")
    .then(({ notifyOpsDiscord }) =>
      notifyOpsDiscord({
        title: "UW rate-limiter queue timeouts surging",
        body:
          `${countInWindow} callers exceeded the ${queueBudgetMs()}ms admission queue budget within the ` +
          `last ${Math.round(QUEUE_TIMEOUT_ALERT_WINDOW_MS / 1000)}s (GLOBAL_MAX_RPS=${GLOBAL_MAX_RPS}). Real ` +
          `demand is exceeding the shared UW rate-limiter ceiling — requests are being DROPPED, not just ` +
          `slow. Re-arms once the rate drops back under ${QUEUE_TIMEOUT_ALERT_THRESHOLD} in a ` +
          `${Math.round(QUEUE_TIMEOUT_ALERT_WINDOW_MS / 1000)}s window.`,
        severity: "warning",
      })
    )
    .catch(() => {
      queueTimeoutAlerted = false; // alert never delivered — allow a later retry
    });
}

/** Record one queue-timeout occurrence; pages ops once the rolling window crosses the sustained
 *  threshold. Called from throttleUw's catch — never changes admission behavior itself. */
export function noteQueueTimeoutForAlert(now: () => number = Date.now): void {
  const nowMs = now();
  queueTimeoutTimestamps = pruneQueueTimeoutWindow([...queueTimeoutTimestamps, nowMs], nowMs);
  if (queueTimeoutTimestamps.length >= QUEUE_TIMEOUT_ALERT_THRESHOLD) {
    alertQueueTimeoutSurgeOnce(queueTimeoutTimestamps.length);
  }
}

/** Re-arm the surge latch once the rolling count has genuinely dropped back under threshold.
 *  Cheap no-op on the common healthy path (queueTimeoutAlerted stays false) so this costs
 *  nothing on every uncontended admission — only does the prune+check work while latched. */
export function noteQueueAdmissionRecoveryForAlert(now: () => number = Date.now): void {
  if (!queueTimeoutAlerted) return;
  queueTimeoutTimestamps = pruneQueueTimeoutWindow(queueTimeoutTimestamps, now());
  if (queueTimeoutTimestamps.length < QUEUE_TIMEOUT_ALERT_THRESHOLD) {
    queueTimeoutAlerted = false;
  }
}

/**
 * Pace a single UW HTTP call through local + optional Redis-global buckets.
 *
 * `onAdmitted`, when supplied, receives the real ms this call waited for a slot
 * (`acquireSlot()`'s own return value — the same number `formatQueueWaitLog` already
 * logs) BEFORE `fn` runs, so a caller can thread queue-wait time into its own
 * telemetry (e.g. unusual-whales.ts's `uwGet` -> trackedFetch's `queueWaitMs`).
 * Purely additive: every existing call site omits it and behaves identically.
 */
export async function throttleUw<T>(
  fn: (signal?: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
  onAdmitted?: (waitedMs: number) => void
): Promise<T> {
  // Hunt-budget gate (cache-reader rule): when a Night Hawk hunt is running, a GENUINE
  // live UW call must first claim a token from the per-hunt budget. Once spent, throw
  // BEFORE touching acquireSlot() so an exhausted hunt never queues on — let alone
  // monopolizes — the shared 2-RPS limiter that the live SPX desk depends on. Inert
  // outside a hunt context (tryClaimHuntUwCall returns true), so the desk/crons are
  // unaffected. The hunt's fetch wrappers catch this sentinel and serve cached/empty.
  if (!tryClaimHuntUwCall()) {
    throw new UwHuntBudgetExhaustedError();
  }
  let waitedMs: number;
  try {
    waitedMs = await acquireSlot(signal);
  } catch (err) {
    if (isQueueTimeout(err)) noteQueueTimeoutForAlert();
    throw err;
  }
  noteQueueAdmissionRecoveryForAlert();
  const logLine = formatQueueWaitLog(waitedMs, isBackgroundUwSweep());
  if (logLine) console.warn(logLine);
  onAdmitted?.(waitedMs);
  try {
    return await fn(signal);
  } finally {
    releaseSlot();
  }
}

/**
 * Dedup identical in-flight GETs and pace through throttleUw.
 *
 * Multiple callers can share ONE in-flight request for the same `key` (e.g. two Night
 * Hawk Legacy candidates, or two entirely different products, both wanting the same
 * ticker's data at once) — `signal` is therefore NOT wired straight into a single
 * AbortController the way `throttleUw`'s own is. Instead this uses
 * `createCoalescedRequestGroup` (coalesced-abort-group.ts): the underlying request is
 * only actually aborted once every attached caller has detached (via its own
 * cancellation, or by the request settling), so one caller's timeout can never yank the
 * response out from under a different, still-active caller sharing the same key.
 *
 * `onAdmitted` is forwarded to throttleUw ONLY for the caller that actually creates the
 * group (a cache miss on `coalescedInflight`). A caller that instead joins an
 * already-in-flight request never itself calls acquireSlot() — there is no meaningful
 * "this caller's own queue wait" to report for it, so `onAdmitted` is simply not invoked
 * in that case rather than reporting someone else's wait time as this caller's own.
 */
export async function throttleUwCoalesced<T>(
  key: string,
  fn: (signal?: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
  onAdmitted?: (waitedMs: number) => void
): Promise<T> {
  let group = coalescedInflight.get(key) as CoalescedRequestGroup<T> | undefined;
  if (!group) {
    group = createCoalescedRequestGroup<T>((groupSignal) => throttleUw(fn, groupSignal, onAdmitted));
    coalescedInflight.set(key, group);
    // Cleanup runs regardless of HOW the group settled (success, real rejection, or an
    // abort-triggered rejection once the last caller detached) — a settled group must
    // never linger in the map for a future caller to mistakenly join.
    void group.promise.catch(() => {}).finally(() => {
      if (coalescedInflight.get(key) === group) coalescedInflight.delete(key);
    });
  }
  const detach = group.attach(signal);
  try {
    return await group.promise;
  } finally {
    detach();
  }
}

/** Run UW tasks one-at-a-time (desk refresh / macro fetches). */
export async function runUwSequential<R extends readonly unknown[]>(
  tasks: { [K in keyof R]: () => Promise<R[K]> }
): Promise<R> {
  const results: unknown[] = [];
  for (const task of tasks) {
    results.push(await task());
  }
  return results as unknown as R;
}

/**
 * Tuple-typed variant of runUwPool — same heterogeneous-results signature as
 * runUwSequential, but overlaps the HTTP round-trips through a small pool.
 * Every task still paces through throttleUw/acquireSlot (2-RPS + concurrency
 * caps), so this changes WAITING, not RATE: sequential execution adds each
 * call's full latency between limiter slots (the audit measured ≥3.6s of pure
 * dead time on buildSpxDesk's 12-call cold path); a pool keeps the limiter's
 * schedule saturated instead. Use for latency-critical lanes (live SPX desk);
 * batch jobs (nighthawk dossiers) can stay on runUwSequential.
 */
export async function runUwPooled<R extends readonly unknown[]>(
  tasks: { [K in keyof R]: () => Promise<R[K]> },
  concurrency = MAX_CONCURRENCY
): Promise<R> {
  const out = await runUwPool(
    tasks as unknown as Array<() => Promise<unknown>>,
    concurrency
  );
  return out as unknown as R;
}

/** Run UW tasks with a small concurrency pool. */
export async function runUwPool<T>(
  tasks: Array<() => Promise<T>>,
  concurrency = MAX_CONCURRENCY
): Promise<T[]> {
  if (!tasks.length) return [];
  const limit = Math.max(1, Math.min(concurrency, tasks.length));
  const out: T[] = new Array(tasks.length);
  let next = 0;

  async function worker(): Promise<void> {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= tasks.length) return;
      out[i] = await tasks[i]();
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return out;
}

export function uwRateLimiterStats(): {
  maxRps: number;
  globalMaxRps: number;
  replicaCount: number;
  degradedLocalRps: number;
  globalMaxConcurrency: number;
  degradedLocalConcurrency: number;
  maxConcurrency: number;
  minSpacingMs: number;
  inFlight: number;
  tokens: number;
  redisGlobal: boolean;
  degraded: boolean;
  circuitOpen: boolean;
  circuitOpenUntil: number | null;
  recent429s: number;
} {
  refillTokens();
  const now = Date.now();
  recent429Timestamps = recent429Timestamps.filter((t) => now - t < SUMMARY_WINDOW_MS);
  const redisGlobal = redisGlobalActive();
  return {
    maxRps: MAX_RPS,
    globalMaxRps: GLOBAL_MAX_RPS,
    replicaCount: REPLICA_COUNT,
    degradedLocalRps: DEGRADED_LOCAL_RPS,
    globalMaxConcurrency: GLOBAL_MAX_CONCURRENCY,
    degradedLocalConcurrency: DEGRADED_LOCAL_CONCURRENCY,
    maxConcurrency: MAX_CONCURRENCY,
    minSpacingMs: MIN_SPACING_MS,
    inFlight,
    tokens,
    redisGlobal,
    // Degraded = global ceiling gone AND we actually divide (multi-replica). A single replica on
    // local pacing is NOT degraded — it is the whole cluster, so full MAX_RPS is correct.
    degraded: !redisGlobal && REPLICA_COUNT > 1,
    circuitOpen: now < circuitOpenUntil,
    circuitOpenUntil: now < circuitOpenUntil ? circuitOpenUntil : null,
    recent429s: recent429Timestamps.length,
  };
}
