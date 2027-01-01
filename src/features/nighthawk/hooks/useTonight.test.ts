import test from "node:test";
import assert from "node:assert/strict";
import type { NightHawkEdition } from "@/features/nighthawk/lib/types";
import { editionRefreshMs, editionUnknown } from "./useTonight";

const edition = (v: Partial<NightHawkEdition>) => v as NightHawkEdition;

test("a timed-out read is unknown, not an empty night, and is asked again within seconds", () => {
  const slow = edition({ available: false, degraded: true });
  assert.equal(editionUnknown(slow), true);
  assert.equal(editionUnknown(undefined), true);
  assert.equal(editionRefreshMs(slow), 3_000);
});

test("a real edition, or a night with none, is settled", () => {
  for (const d of [edition({ available: true, plays: [] }), edition({ available: false }), edition({ available: true, degraded: true })]) {
    assert.equal(editionUnknown(d), false);
    assert.equal(editionRefreshMs(d), 120_000);
  }
});
