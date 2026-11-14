/**
 * HELIX repeat-hit milestone gate — ping at 3rd / 5th / 10th contract hit, not every repeat.
 */
import type { HelixDiscordFlowInput } from "@/lib/helix-discord-format";
import { flowContractKeyOrUnknown } from "@/lib/helix/contract-identity";
import { sharedCacheGet, sharedCacheSet, sharedCacheSetNx, sharedCacheDel } from "@/lib/shared-cache";

export type HelixMilestoneDeps = {
  get: typeof sharedCacheGet;
  set: typeof sharedCacheSet;
  setNx: typeof sharedCacheSetNx;
  del: typeof sharedCacheDel;
};

const defaultHelixMilestoneDeps: HelixMilestoneDeps = {
  get: sharedCacheGet,
  set: sharedCacheSet,
  setNx: sharedCacheSetNx,
  del: sharedCacheDel,
};

export const HELIX_STACK_MILESTONES = [3, 5, 10] as const;

const MILESTONE_TTL_SEC = 8 * 60 * 60;

/**
 * Cache key holding which milestone a contract has already posted.
 *
 * This used to quantise the strike to the nearest DOLLAR, which made two separately traded
 * contracts share ONE counter — and here that direction is SUPPRESSION, not overstatement: once
 * `INTC 92.5P` had posted its 3rd-hit milestone, a genuine 3rd hit on `INTC 93P` read
 * `lastPosted: 3` and never posted. No error, no log, just an alert that does not arrive.
 *
 * A cache bucket must exist even for a malformed row, so this uses the never-null variant — which
 * keeps ticker/expiry/side rather than collapsing every unusable-strike row onto one counter.
 */
export function helixContractKey(flow: HelixDiscordFlowInput): string {
  return flowContractKeyOrUnknown(flow);
}

export function isHelixRepeatFlow(flow: HelixDiscordFlowInput): boolean {
  return /repeat/i.test(String(flow.alert_rule || ""));
}

/** Highest milestone crossed by `hitCount` that is above `lastPosted`. */
export function hitMilestoneForCount(hitCount: number, lastPosted: number): number | null {
  if (!Number.isFinite(hitCount) || hitCount < 1) return null;
  let best: number | null = null;
  for (const m of HELIX_STACK_MILESTONES) {
    if (hitCount >= m && m > lastPosted) best = m;
  }
  return best;
}

export function shouldPostHelixRepeatLive(hitCount: number, lastPosted: number): boolean {
  return hitMilestoneForCount(hitCount, lastPosted) != null;
}

type MilestoneState = { lastPosted: number; hitCount: number };

function milestoneKey(contractKey: string): string {
  return `helix-discord-milestone:${contractKey}`;
}

const MILESTONE_MUTEX_TTL_SEC = 5;
const MILESTONE_MUTEX_MAX_WAIT_MS = 500;
const MILESTONE_MUTEX_RETRY_MS = 15;

/**
 * Serializes concurrent read-modify-write cycles against the SAME `mutexKey` — same shape as
 * `discord-burst-buffer.ts`'s `withBurstMutex` (sibling fix, round 611/#8059), reproduced here
 * rather than imported because that helper is module-private and this call site needs its own
 * per-contract key. A short, best-effort SPIN-WAIT mutex (`setNx` acquire, `del` release on a
 * tiny TTL), not a full fenced lock — this is held for a handful of Redis round trips around a
 * per-contract key, so a short TTL is itself the safety margin. On sustained contention past
 * `maxWaitMs`, this falls through and runs WITHOUT the lock rather than blocking indefinitely —
 * strictly the pre-existing (racy) behavior, never a regression below today's floor.
 */
async function withMilestoneMutex<T>(
  mutexKey: string,
  fn: () => Promise<T>,
  deps: HelixMilestoneDeps,
  maxWaitMs = MILESTONE_MUTEX_MAX_WAIT_MS
): Promise<T> {
  const deadline = Date.now() + maxWaitMs;
  for (;;) {
    const acquired = await deps.setNx(mutexKey, 1, MILESTONE_MUTEX_TTL_SEC).catch(() => false);
    if (acquired) {
      try {
        return await fn();
      } finally {
        await deps.del(mutexKey).catch(() => undefined);
      }
    }
    if (Date.now() >= deadline) return fn();
    await new Promise((resolve) => setTimeout(resolve, MILESTONE_MUTEX_RETRY_MS));
  }
}

/**
 * ROOT CAUSE this closes: the read-modify-write below used to be a plain GET-then-SET — two
 * separate Redis round trips with no atomicity between them. The real call site
 * (`notifyHelixDiscordFlow`, invoked from `flow-persist.ts`'s per-row `void notifyDiscord(event)`
 * fire-and-forget fan-out — the EXACT same concurrency hazard already fixed for the sibling burst
 * buffer in `discord-burst-buffer.ts`, round 611/#8059) can have two invocations for the SAME
 * contract genuinely in flight at once: a repeat-hit contract getting rapidly re-printed is
 * exactly the scenario `HELIX_STACK_MILESTONES` exists to collapse. Two concurrent calls racing
 * on the same key can both read the SAME `prev` state before either writes, both independently
 * cross the SAME milestone threshold, and both post — a duplicate "Nth hit" Discord embed for one
 * real milestone. Wrapping the whole read-modify-write in `withMilestoneMutex` serializes
 * same-contract callers so the second one always builds its decision from the FIRST one's
 * committed write (see this file's test suite for a forced-interleaving reproduction of the
 * double-post under the old unlocked shape).
 *
 * Resolve repeat-hit count and whether this print should post live.
 * Non-repeat flows always return `post: true`.
 */
export async function resolveHelixMilestoneGate(
  flow: HelixDiscordFlowInput,
  hitCountHint?: number,
  deps: HelixMilestoneDeps = defaultHelixMilestoneDeps
): Promise<{ post: boolean; hitCount: number; milestone: number | null }> {
  if (!isHelixRepeatFlow(flow)) {
    return { post: true, hitCount: hitCountHint ?? 1, milestone: null };
  }

  const contract = helixContractKey(flow);
  const key = milestoneKey(contract);

  return withMilestoneMutex(
    `helix-discord-milestone-lock:${contract}`,
    async () => {
      const prev = (await deps.get<MilestoneState>(key)) ?? { lastPosted: 0, hitCount: 0 };
      const hitCount = Math.max(hitCountHint ?? 0, prev.hitCount + 1, flow.stack_hits?.length ?? 0);
      const milestone = hitMilestoneForCount(hitCount, prev.lastPosted);
      const post = milestone != null;

      if (post && milestone != null) {
        await deps.set(key, { lastPosted: milestone, hitCount }, MILESTONE_TTL_SEC);
      } else {
        await deps.set(key, { lastPosted: prev.lastPosted, hitCount }, MILESTONE_TTL_SEC);
      }

      return { post, hitCount, milestone };
    },
    deps
  );
}
