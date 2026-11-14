import { test } from "node:test";
import assert from "node:assert/strict";
import { claimAndSendOnce } from "./claim-and-send-once";

/**
 * A minimal fake store with REAL atomic-NX semantics (one Map, no artificial locking) —
 * exactly what sharedCacheSetNx provides against real Redis (`SET key val NX EX ttl`, a
 * single round trip). Used both to reproduce the OLD get-then-set race below and to prove
 * claimAndSendOnce's atomic-claim fix closes it.
 */
function makeFakeStore() {
  const store = new Map<string, unknown>();
  return {
    async get(key: string): Promise<unknown> {
      return store.has(key) ? store.get(key) : null;
    },
    async set(key: string, value: unknown): Promise<void> {
      store.set(key, value);
    },
    async setNx(key: string, value: unknown): Promise<boolean> {
      if (store.has(key)) return false;
      store.set(key, value);
      return true;
    },
    async del(key: string): Promise<void> {
      store.delete(key);
    },
  };
}

/**
 * Reproduces the OLD pattern gex-alerts.ts used before this fix: GET the dedup key, bail if
 * present, otherwise run `send()` (the async work — in production, sendWebPush's network
 * round-trip) and only SET the dedup key afterwards. The gap between the GET and the SET is
 * exactly the width of `send()`, which is why two overlapping cron invocations racing on the
 * same key can both pass the GET before either has executed the SET.
 */
async function oldGetThenSetClaim<T>(
  key: string,
  claimValue: unknown,
  send: () => Promise<T>,
  store: ReturnType<typeof makeFakeStore>
): Promise<{ status: "sent"; result: T } | { status: "already_claimed" }> {
  const already = await store.get(key);
  if (already) return { status: "already_claimed" };
  const result = await send();
  await store.set(key, claimValue);
  return { status: "sent", result };
}

test("OLD get-then-set pattern double-sends under forced concurrent interleaving (demonstrates the race this fix closes)", async () => {
  const store = makeFakeStore();
  let sendCalls = 0;
  const send = async () => {
    sendCalls++;
    // Mirrors the real gap: sendWebPush is itself an async network call, so other concurrent
    // invocations get a window to also pass their own GET before this one's SET lands.
    await new Promise((resolve) => setImmediate(resolve));
    return { sent: 1 };
  };

  // Two "concurrent cron invocations" racing on the exact same dedup key.
  const [a, b] = await Promise.all([
    oldGetThenSetClaim("gex-alert-sent:SPY:flip_crossed:2026-11-14", { at: "t" }, send, store),
    oldGetThenSetClaim("gex-alert-sent:SPY:flip_crossed:2026-11-14", { at: "t" }, send, store),
  ]);

  // RED proof: the old shape lets BOTH callers observe "absent" and BOTH call send() —
  // a duplicated push broadcast to every subscriber for the same gamma-regime cross.
  assert.equal(sendCalls, 2, "old get-then-set pattern should double-send under this interleaving");
  assert.equal(a.status, "sent");
  assert.equal(b.status, "sent");
});

test("claimAndSendOnce sends exactly once under the SAME forced concurrent interleaving", async () => {
  const store = makeFakeStore();
  let sendCalls = 0;
  const send = async () => {
    sendCalls++;
    await new Promise((resolve) => setImmediate(resolve));
    return { sent: 1 };
  };

  const deps = { setNx: store.setNx, del: store.del };

  const [a, b] = await Promise.all([
    claimAndSendOnce("gex-alert-sent:SPY:flip_crossed:2026-11-14", { at: "t" }, 86_400, send, deps),
    claimAndSendOnce("gex-alert-sent:SPY:flip_crossed:2026-11-14", { at: "t" }, 86_400, send, deps),
  ]);

  // GREEN proof: the atomic claim means exactly one caller wins the SET NX and calls send();
  // the other observes the claim already held and never calls send() at all.
  assert.equal(sendCalls, 1, "claimAndSendOnce must send exactly once under a concurrent race");
  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses, ["already_claimed", "sent"]);
});

test("claimAndSendOnce releases the claim on a thrown send, so a later tick can retry", async () => {
  const store = makeFakeStore();
  const key = "gex-alert-sent:SPY:regime_flipped:2026-11-14";
  const deps = { setNx: store.setNx, del: store.del };

  const failing = await claimAndSendOnce(key, { at: "t" }, 86_400, async () => {
    throw new Error("sendWebPush upstream failure");
  }, deps);
  assert.equal(failing.status, "failed");

  // Claim must have been released — a fresh claim on the same key succeeds (retry next tick).
  const retry = await claimAndSendOnce(key, { at: "t" }, 86_400, async () => ({ sent: 1 }), deps);
  assert.equal(retry.status, "sent");
});

test("claimAndSendOnce never calls send() a second time once the key is already claimed (no interleaving needed)", async () => {
  const store = makeFakeStore();
  const key = "gex-alert-sent:SPX:net_gex_sign_flipped:2026-11-14";
  const deps = { setNx: store.setNx, del: store.del };

  let sendCalls = 0;
  const send = async () => {
    sendCalls++;
    return { sent: 1 };
  };

  await claimAndSendOnce(key, { at: "t" }, 86_400, send, deps);
  await claimAndSendOnce(key, { at: "t" }, 86_400, send, deps);
  await claimAndSendOnce(key, { at: "t" }, 86_400, send, deps);

  assert.equal(sendCalls, 1);
});
