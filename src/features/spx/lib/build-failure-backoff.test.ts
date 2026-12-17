import { test } from "node:test";
import assert from "node:assert/strict";
import { BuildCoolingDownError, withFailureBackoff } from "./build-failure-backoff";

test("withFailureBackoff: a failed build is not re-run inside the cooldown window", async () => {
  let clock = 1_000;
  let calls = 0;
  const guarded = withFailureBackoff(
    "spx-desk",
    async () => {
      calls++;
      throw new Error("Polygon /v3/snapshot/indices → 403");
    },
    60_000,
    () => clock
  );

  await assert.rejects(guarded(), /403/);
  assert.equal(calls, 1);

  // Polls inside the window fail fast without invoking the expensive builder.
  for (let i = 0; i < 50; i++) {
    clock += 500;
    await assert.rejects(guarded(), (e: unknown) => e instanceof BuildCoolingDownError);
  }
  assert.equal(calls, 1, "builder must not run again while cooling down");

  // After the window, exactly one real retry happens.
  clock = 1_000 + 60_000;
  await assert.rejects(guarded(), /403/);
  assert.equal(calls, 2);
});

test("withFailureBackoff: success passes through and clears the cooldown", async () => {
  let clock = 0;
  let fail = true;
  let calls = 0;
  const guarded = withFailureBackoff(
    "spx-desk",
    async () => {
      calls++;
      if (fail) throw new Error("upstream down");
      return { ok: true };
    },
    60_000,
    () => clock
  );

  await assert.rejects(guarded(), /upstream down/);
  fail = false;
  clock = 60_000;
  assert.deepEqual(await guarded(), { ok: true });
  // No cooldown after a success: the next call runs the builder immediately.
  clock = 60_001;
  assert.deepEqual(await guarded(), { ok: true });
  assert.equal(calls, 3);
});
