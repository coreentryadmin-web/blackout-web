import test, { mock } from "node:test";
import assert from "node:assert/strict";

// A standby that hears nothing from Redis, while the real worker's lease is still there.
let free = false;
let wrote = 0;
mock.module(new URL("../shared-cache.ts", import.meta.url).href, {
  namedExports: { sharedCacheGet: async () => null, sharedCacheSet: async () => void wrote++, sharedCacheSetNx: async () => free },
});
const lease = import("./lease");

const main = { id: "m", primary: true };
const spare = { id: "s", primary: false };

test("the dedicated worker takes the lease from a standby, and not from another dedicated one", async () => {
  const { decide } = await lease;
  assert.equal(decide(null, main, 0).take, true);
  assert.equal(decide(spare, main, 0).take, true);
  assert.equal(decide({ id: "old", primary: true }, main, 0).take, false);
  assert.equal(decide(main, main, 0).take, true);
});

test("a standby waits before stepping in, and starts counting again when the leader is back", async () => {
  const { decide } = await lease;
  let missed = 0;
  const step = (cur: typeof main | null) => {
    const d = decide(cur, spare, missed);
    missed = d.missed;
    return d.take;
  };
  assert.deepEqual([step(null), step(null), step(main), step(null), step(null), step(null)], [false, false, false, false, false, true]);
});

test("a standby too busy to hear Redis never pushes out the worker that holds the lease", async () => {
  const { holdLease } = await lease;
  for (let i = 0; i < 7; i++) assert.equal(await holdLease(false), false);
  assert.equal(wrote, 0);
  free = true;
  const got = [];
  for (let i = 0; i < 3; i++) got.push(await holdLease(false));
  assert.ok(got.includes(true), "steps in once the lease is really free");
});
