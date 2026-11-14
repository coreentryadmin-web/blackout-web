import assert from "node:assert/strict";
import { test, mock, before, beforeEach } from "node:test";

// REAL BEHAVIOR test for fetchBenzingaCatalysts/fetchBenzingaAfterHoursMovers's cache-write
// decision — mocking polygon-rate-limiter/config/server-cache per node:test's
// --experimental-test-module-mocks so the actual serverCache-wrapping logic runs for real, not
// just a regex check against the source. Same established pattern as
// polygon-macro-fetch-failure.test.ts / meridian-benzinga-earnings.test.ts. Kept in its own file
// (not polygon-news.test.ts, which covers a sibling module) because mock.module() must run
// before anything resolves the target module's dependency graph — a static top-level import of
// "./polygon" elsewhere in this directory would already have loaded the real
// ./polygon-rate-limiter and @/lib/server-cache before any mock.module() call here could apply.

process.env.POLYGON_API_KEY = "test-polygon-key";
process.env.POLYGON_API_BASE = "https://api.massive.com";

type FetchOutcome = { kind: "ok" } | { kind: "fail"; status: number };

let newsOutcome: FetchOutcome = { kind: "ok" };
let fetchCallCount = 0;

// Relative specifier, not the "@/..." alias — tsx's alias rewrite only applies to statically-
// parsed top-level `import ... from` statements, not to mock.module()'s specifier string.
mock.module("./polygon-rate-limiter", {
  namedExports: {
    polygonTrackedFetch: async (_endpointKey: string, _url: string): Promise<Response> => {
      fetchCallCount++;
      if (newsOutcome.kind === "fail") {
        return { status: newsOutcome.status, ok: false, json: async () => ({}) } as Response;
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({
          results: [
            {
              id: "1",
              title: "FDA approves partnered therapy",
              published: "2026-11-10T14:00:00Z",
              channels: ["fda"],
            },
          ],
        }),
      } as Response;
    },
  },
});

mock.module("./config", {
  namedExports: {
    polygonConfigured: () => true,
  },
});

// Captures whatever value the real caching logic would store, without pulling in Redis/memory
// machinery — lets each test assert directly on what WOULD get written for the given key.
const cacheWrites = new Map<string, unknown>();
mock.module("../server-cache", {
  namedExports: {
    serverCache: async <T>(key: string, _ttl: number, fn: () => Promise<T>): Promise<T> => {
      // Mirrors server-cache.ts's own refreshCache(): only the loader's SUCCESS branch writes
      // into the store; a rejection propagates to the caller untouched and nothing is recorded.
      const value = await fn();
      cacheWrites.set(key, value);
      return value;
    },
    TTL: { NEWS: 120_000 },
  },
});

let fetchBenzingaCatalysts: typeof import("./polygon").fetchBenzingaCatalysts;
let fetchBenzingaAfterHoursMovers: typeof import("./polygon").fetchBenzingaAfterHoursMovers;

before(async () => {
  ({ fetchBenzingaCatalysts, fetchBenzingaAfterHoursMovers } = await import("./polygon"));
});

beforeEach(() => {
  newsOutcome = { kind: "ok" };
  fetchCallCount = 0;
  cacheWrites.clear();
});

test("fetchBenzingaCatalysts: a genuine upstream FAILURE is never written into the cache as a confirmed-empty result", async () => {
  // Regression for the bug: the old code's `try { ... } catch { return []; }` sat INSIDE the
  // serverCache loader, so a real 500/403 (e.g. the live 2026-11-07 Benzinga entitlement outage)
  // resolved the loader successfully with `[]` — indistinguishable from "this ticker genuinely
  // has no catalysts" — and server-cache.ts's refreshCache() would have pinned that `[]` into
  // Redis/memory for the full TTL.NEWS window purely because the loader never rejected.
  newsOutcome = { kind: "fail", status: 500 };
  const result = await fetchBenzingaCatalysts("NVDA", 5);
  assert.deepEqual(result, [], "caller still gets a graceful empty array, not a throw");
  assert.equal(
    cacheWrites.has("benzinga:catalysts:v2:NVDA"),
    false,
    "a genuine fetch failure must never be written into the cache"
  );
});

test("fetchBenzingaCatalysts: a genuine SUCCESS with real catalysts is cached normally", async () => {
  const result = await fetchBenzingaCatalysts("NVDA", 5);
  assert.equal(result.length, 1);
  assert.equal(result[0].title, "FDA approves partnered therapy");
  const cached = cacheWrites.get("benzinga:catalysts:v2:NVDA");
  assert.ok(Array.isArray(cached) && cached.length === 1, "a real success is still cached");
});

test("fetchBenzingaCatalysts: a failure does not poison a later, successful retry under the same key", async () => {
  newsOutcome = { kind: "fail", status: 429 };
  const failed = await fetchBenzingaCatalysts("TSLA", 5);
  assert.deepEqual(failed, []);
  assert.equal(cacheWrites.has("benzinga:catalysts:v2:TSLA"), false);

  // Upstream recovers — because nothing was cached on the failed attempt, this call actually
  // re-fetches instead of serving a frozen empty result for the rest of TTL.NEWS.
  newsOutcome = { kind: "ok" };
  const callsBefore = fetchCallCount;
  const recovered = await fetchBenzingaCatalysts("TSLA", 5);
  assert.ok(fetchCallCount > callsBefore, "a retry after a failure must actually re-fetch");
  assert.equal(recovered.length, 1);
  assert.ok(cacheWrites.has("benzinga:catalysts:v2:TSLA"));
});

test("fetchBenzingaAfterHoursMovers: a genuine upstream FAILURE is never written into the shared market-wide cache entry", async () => {
  newsOutcome = { kind: "fail", status: 503 };
  const result = await fetchBenzingaAfterHoursMovers(15);
  assert.deepEqual(result, [], "caller still gets a graceful empty array, not a throw");
  assert.equal(
    cacheWrites.has("benzinga:afterhours-movers:15"),
    false,
    "a genuine fetch failure must never be written into the shared market-wide cache key"
  );
});

test("fetchBenzingaAfterHoursMovers: a genuine SUCCESS is cached normally", async () => {
  const result = await fetchBenzingaAfterHoursMovers(15);
  assert.equal(result.length, 1);
  assert.ok(cacheWrites.has("benzinga:afterhours-movers:15"));
});
