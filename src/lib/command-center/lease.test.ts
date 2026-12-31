import test from "node:test";
import assert from "node:assert/strict";
import { decide } from "./lease";

const main = { id: "m", primary: true };
const spare = { id: "s", primary: false };

test("the dedicated worker takes the lease from a standby, and not from another dedicated one", () => {
  assert.equal(decide(null, main, 0).take, true);
  assert.equal(decide(spare, main, 0).take, true);
  assert.equal(decide({ id: "old", primary: true }, main, 0).take, false);
  assert.equal(decide(main, main, 0).take, true);
});

test("a standby waits before stepping in, and starts counting again when the leader is back", () => {
  let missed = 0;
  const step = (cur: typeof main | null) => {
    const d = decide(cur, spare, missed);
    missed = d.missed;
    return d.take;
  };
  assert.deepEqual([step(null), step(null), step(main), step(null), step(null), step(null)], [false, false, false, false, false, true]);
});
