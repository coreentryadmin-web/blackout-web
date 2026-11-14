import assert from "node:assert/strict";
import { test } from "node:test";
import {
  helixContractKey,
  hitMilestoneForCount,
  isHelixRepeatFlow,
  shouldPostHelixRepeatLive,
  resolveHelixMilestoneGate,
  HELIX_STACK_MILESTONES,
} from "./helix-discord-milestone.ts";

const flow = {
  ticker: "NVDA",
  premium: 900_000,
  option_type: "CALL",
  expiry: "2026-08-21",
  strike: 140,
  alert_rule: "RepeatedHits",
};

test("isHelixRepeatFlow detects repeat alert rules", () => {
  assert.equal(isHelixRepeatFlow(flow), true);
  assert.equal(isHelixRepeatFlow({ ...flow, alert_rule: null }), false);
});

test("hitMilestoneForCount fires at 3 5 10", () => {
  assert.equal(hitMilestoneForCount(2, 0), null);
  assert.equal(hitMilestoneForCount(3, 0), 3);
  assert.equal(hitMilestoneForCount(4, 3), null);
  assert.equal(hitMilestoneForCount(5, 3), 5);
  assert.equal(hitMilestoneForCount(10, 5), 10);
  assert.equal(HELIX_STACK_MILESTONES.join(","), "3,5,10");
});

test("shouldPostHelixRepeatLive only on milestones", () => {
  assert.equal(shouldPostHelixRepeatLive(1, 0), false);
  assert.equal(shouldPostHelixRepeatLive(3, 0), true);
  assert.equal(shouldPostHelixRepeatLive(4, 3), false);
});

test("helixContractKey is stable per contract", () => {
  // Strike is now quantised in MILLS, not dollars — see lib/helix/contract-identity.ts.
  assert.equal(helixContractKey(flow), "NVDA|140000|2026-08-21|C");
  assert.equal(helixContractKey({ ...flow, strike: 140.0000000001 }), helixContractKey(flow));
});

test("helixContractKey separates a half-dollar strike from the strike above it", () => {
  // The old assertion above checked only that ONE contract keyed stably, so it could not see that
  // TWO contracts keyed the SAME. Under the dollar-rounded key, 92.5P and 93P shared one milestone
  // counter, and the second contract's genuine 3rd hit found lastPosted:3 and never posted.
  const p925 = { ...flow, ticker: "INTC", option_type: "PUT", strike: 92.5 };
  const p93 = { ...p925, strike: 93 };
  assert.notEqual(helixContractKey(p925), helixContractKey(p93));
});

test("helixContractKey still buckets a strikeless row by ticker/expiry/side", () => {
  // A cache key must exist for every row, but an unusable strike must not collapse unrelated
  // contracts onto one counter.
  const noStrike = { ...flow, strike: Number.NaN };
  assert.match(helixContractKey(noStrike), /nostrike/);
  assert.notEqual(helixContractKey(noStrike), helixContractKey({ ...noStrike, option_type: "PUT" }));
});

// ── TOCTOU / lost-update race on resolveHelixMilestoneGate (round 614, sibling of the
// discord-burst-buffer lost-update fix, round 611/#8059) ──────────────────────────────────────

/** A minimal fake store with REAL atomic-NX semantics (one Map, no artificial locking) — same
 *  style as discord-burst-buffer.test.ts's fake deps. */
function makeFakeDeps() {
  const store = new Map<string, unknown>();
  return {
    store,
    async get<T>(key: string) {
      return store.has(key) ? (store.get(key) as T) : null;
    },
    async set(key: string, value: unknown) {
      store.set(key, value);
    },
    async setNx(key: string, value: unknown) {
      if (store.has(key)) return false;
      store.set(key, value);
      return true;
    },
    async del(key: string) {
      store.delete(key);
    },
  };
}

const repeatFlow = { ...flow, ticker: "INTC", strike: 50, alert_rule: "RepeatedHits" };

/**
 * Reproduces the OLD shape `resolveHelixMilestoneGate` used before this fix: GET the milestone
 * state, compute the next decision, then SET it back — no lock around the two round trips.
 * `artificialGap` stands in for the real gap production has between the GET and the SET (any
 * await in between — e.g. the surrounding function's own async work).
 */
async function oldUnlockedResolve(
  deps: ReturnType<typeof makeFakeDeps>,
  key: string,
  hitCountHint: number
): Promise<{ post: boolean; hitCount: number; milestone: number | null }> {
  const prev = (await deps.get<{ lastPosted: number; hitCount: number }>(key)) ?? {
    lastPosted: 0,
    hitCount: 0,
  };
  await new Promise((resolve) => setImmediate(resolve)); // the forced interleaving window
  const hitCount = Math.max(hitCountHint, prev.hitCount + 1);
  const milestone = hitMilestoneForCount(hitCount, prev.lastPosted);
  const post = milestone != null;
  if (post && milestone != null) {
    await deps.set(key, { lastPosted: milestone, hitCount });
  } else {
    await deps.set(key, { lastPosted: prev.lastPosted, hitCount });
  }
  return { post, hitCount, milestone };
}

test("RED: old GET-then-SET shape double-posts the same milestone under forced concurrency", async () => {
  const deps = makeFakeDeps();
  const key = "helix-discord-milestone:test-old";
  await deps.set(key, { lastPosted: 0, hitCount: 2 });

  // Two flow rows for the SAME contract, both arriving close enough to compute hitCountHint=3
  // (realistic: stack_hits lengths tie), racing on the identical dedup key.
  const [a, b] = await Promise.all([
    oldUnlockedResolve(deps, key, 3),
    oldUnlockedResolve(deps, key, 3),
  ]);

  const postedCount = [a, b].filter((r) => r.post).length;
  assert.equal(postedCount, 2, "both concurrent callers should wrongly post the SAME milestone");
  assert.equal(a.milestone, 3);
  assert.equal(b.milestone, 3);
});

test("GREEN: resolveHelixMilestoneGate posts a milestone exactly once under the identical interleaving", async () => {
  const deps = makeFakeDeps();
  const contract = helixContractKey(repeatFlow);
  const key = `helix-discord-milestone:${contract}`;
  await deps.set(key, { lastPosted: 0, hitCount: 2 });

  // Inject an artificial gap inside the locked section via a wrapped `get`, mirroring the same
  // real-world async gap the RED test forces outside any lock.
  const gappedDeps = {
    ...deps,
    get: async <T>(k: string) => {
      const v = await deps.get<T>(k);
      await new Promise((resolve) => setImmediate(resolve));
      return v;
    },
  };

  const [a, b] = await Promise.all([
    resolveHelixMilestoneGate(repeatFlow, 3, gappedDeps),
    resolveHelixMilestoneGate(repeatFlow, 3, gappedDeps),
  ]);

  const postedCount = [a, b].filter((r) => r.post).length;
  assert.equal(postedCount, 1, "exactly one concurrent caller should win the milestone post");
  const final = await deps.get<{ lastPosted: number; hitCount: number }>(key);
  assert.equal(final?.lastPosted, 3);
});

test("resolveHelixMilestoneGate: the mutex is released after use (a later call doesn't hang)", async () => {
  const deps = makeFakeDeps();
  const r1 = await resolveHelixMilestoneGate(repeatFlow, 3, deps);
  assert.equal(r1.post, true);
  // A second, SEQUENTIAL call for a higher count must not be blocked by a stuck mutex key.
  const r2 = await resolveHelixMilestoneGate(repeatFlow, 5, deps);
  assert.equal(r2.post, true);
  assert.equal(r2.milestone, 5);
});

test("resolveHelixMilestoneGate: different contracts' mutexes don't serialize against each other", async () => {
  const deps = makeFakeDeps();
  const flowA = { ...repeatFlow, ticker: "AAPL" };
  const flowB = { ...repeatFlow, ticker: "MSFT" };
  const [a, b] = await Promise.all([
    resolveHelixMilestoneGate(flowA, 3, deps),
    resolveHelixMilestoneGate(flowB, 3, deps),
  ]);
  assert.equal(a.post, true);
  assert.equal(b.post, true);
});
