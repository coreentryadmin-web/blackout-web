import assert from "node:assert/strict";
import { test } from "node:test";
import {
  burstWindowExpired,
  ingestBurstItemPure,
  ingestDiscordBurst,
  discordBurstWindowSec,
  type BurstBufferDeps,
  type DiscordBurstBuffer,
} from "./discord-burst-buffer.ts";

/** A minimal fake store with REAL atomic-NX semantics (one Map, no artificial locking) — the
 *  same style as shared-cache.test.ts's fake Redis, reused here as injectable `BurstBufferDeps`. */
function makeFakeDeps(): BurstBufferDeps & { store: Map<string, unknown> } {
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

/**
 * Reproduces the OLD shape `ingestDiscordBurst` used before this fix: GET the buffer, compute
 * the next state with the SAME pure `ingestBurstItemPure`, then SET it back — no lock around the
 * two round trips. `artificialGap` stands in for the real gap in production: two fire-and-forget
 * `notifyDiscord(event)`/WS-message-driven calls for the same ticker, each already in flight
 * before either's SET has landed.
 */
async function oldUnlockedIngest<T>(
  deps: BurstBufferDeps,
  bufKey: string,
  ticker: string,
  item: T,
  nowMs: number,
  windowSec: number
): Promise<void> {
  const existing = await deps.get<DiscordBurstBuffer<T>>(bufKey);
  await new Promise((resolve) => setImmediate(resolve)); // the forced interleaving window
  const { next } = ingestBurstItemPure(existing, ticker, item, nowMs, windowSec);
  await deps.set(bufKey, next, windowSec + 120);
}

test("discordBurstWindowSec defaults to 240s", () => {
  assert.equal(discordBurstWindowSec(), 240);
});

test("ingestBurstItemPure starts a fresh buffer on first item", () => {
  const now = 1_000_000;
  const { flush, next } = ingestBurstItemPure(null, "NVDA", { p: 1 }, now, 240);
  assert.equal(flush, null);
  assert.equal(next.items.length, 1);
  assert.equal(next.ticker, "NVDA");
});

test("ingestBurstItemPure flushes when window rolls", () => {
  const windowSec = 240;
  const start = 1_000_000;
  const first = ingestBurstItemPure(null, "NVDA", { p: 1 }, start, windowSec);
  const rolled = ingestBurstItemPure(
    first.next,
    "NVDA",
    { p: 2 },
    start + windowSec * 1000 + 1,
    windowSec
  );
  assert.equal(rolled.flush?.length, 1);
  assert.equal(rolled.next.items.length, 1);
  assert.deepEqual(rolled.next.items[0], { p: 2 });
});

test("burstWindowExpired is false inside window", () => {
  const buf = { ticker: "SPY", items: [{}], windowStartMs: 0, lastAtMs: 1000 };
  assert.equal(burstWindowExpired(buf, 1000 + 239_000, 240), false);
  assert.equal(burstWindowExpired(buf, 1000 + 241_000, 240), true);
});

// ── Lost-update race on the buffer write (root cause this PR fixes) ────────────────────────────

test("RED: the OLD unlocked get-modify-set pattern drops one of two concurrent same-ticker items", async () => {
  const deps = makeFakeDeps();
  const bufKey = "discord-burst:helix:NVDA";
  const nowMs = 1_000_000;

  // Two "fire-and-forget" ingests for the SAME ticker, genuinely concurrent (two separate flow
  // prints on a busy contract landing within the same tick — see flow-persist.ts's `void
  // notifyDiscord(event)` fan-out).
  await Promise.all([
    oldUnlockedIngest(deps, bufKey, "NVDA", { p: 1 }, nowMs, 240),
    oldUnlockedIngest(deps, bufKey, "NVDA", { p: 2 }, nowMs + 1, 240),
  ]);

  const finalBuf = (await deps.get<DiscordBurstBuffer<{ p: number }>>(bufKey))!;
  // RED proof: only ONE of the two items survives — the second SET clobbered the first's append.
  // A real alert item silently vanished and will never be posted to Discord.
  assert.equal(
    finalBuf.items.length,
    1,
    "old unlocked get-modify-set should lose one of the two concurrent items"
  );
});

test("GREEN: ingestDiscordBurst (mutex-protected) keeps BOTH concurrent same-ticker items", async () => {
  const deps = makeFakeDeps();
  const nowMs = 1_000_000;

  await Promise.all([
    ingestDiscordBurst("helix", "NVDA", { p: 1 }, new Date(nowMs), deps),
    ingestDiscordBurst("helix", "NVDA", { p: 2 }, new Date(nowMs + 1), deps),
  ]);

  const finalBuf = await deps.get<DiscordBurstBuffer<{ p: number }>>("discord-burst:helix:NVDA");
  assert.equal(finalBuf?.items.length, 2, "both concurrent items must survive under the mutex");
  const premiums = finalBuf!.items.map((i) => i.p).sort();
  assert.deepEqual(premiums, [1, 2]);
});

test("ingestDiscordBurst does not race two DIFFERENT tickers against each other's lock", async () => {
  const deps = makeFakeDeps();
  const nowMs = 1_000_000;

  const [a, b] = await Promise.all([
    ingestDiscordBurst("helix", "NVDA", { p: 1 }, new Date(nowMs), deps),
    ingestDiscordBurst("helix", "TSLA", { p: 2 }, new Date(nowMs), deps),
  ]);
  assert.equal(a.flush, null);
  assert.equal(b.flush, null);

  const nvda = await deps.get<DiscordBurstBuffer<{ p: number }>>("discord-burst:helix:NVDA");
  const tsla = await deps.get<DiscordBurstBuffer<{ p: number }>>("discord-burst:helix:TSLA");
  assert.equal(nvda?.items.length, 1);
  assert.equal(tsla?.items.length, 1);
});

test("ingestDiscordBurst releases its mutex even when three calls race on the same ticker", async () => {
  const deps = makeFakeDeps();
  const nowMs = 1_000_000;

  await Promise.all([
    ingestDiscordBurst("darkpool", "SPY", { p: 1 }, new Date(nowMs), deps),
    ingestDiscordBurst("darkpool", "SPY", { p: 2 }, new Date(nowMs + 1), deps),
    ingestDiscordBurst("darkpool", "SPY", { p: 3 }, new Date(nowMs + 2), deps),
  ]);

  const finalBuf = await deps.get<DiscordBurstBuffer<{ p: number }>>("discord-burst:darkpool:SPY");
  assert.equal(finalBuf?.items.length, 3, "all three concurrent items must survive");
  // The mutex key itself must be released, not left stuck, after the race resolves.
  assert.equal(deps.store.has("discord-burst-lock:darkpool:SPY"), false);
});
