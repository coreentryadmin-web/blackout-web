import test from "node:test";
import assert from "node:assert/strict";
import type { NightHawkEdition } from "@/features/nighthawk/lib/types";
import { editionRefreshMs, editionUnknown, gateWarning } from "./edition-status";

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

test("a play that failed a check says so, and why", () => {
  const stale = "spot quote is from 2026-12-30, not the session being published from (2026-12-31)";
  const far = "target $300 is 2.4× ATR14 ($5) from the entry edge $288 (max 2×)";
  assert.match(gateWarning({ gate_promoted: true, gate_warnings: [stale] })!, /the price it used was out of date\./);
  assert.match(gateWarning({ gate_promoted: true, gate_warnings: [stale, far] })!, /out of date, and the target is a long way off/);
  assert.match(gateWarning({ gate_promoted: true })!, /^Didn't pass every check\./);
  assert.equal(gateWarning({ gate_promoted: false, gate_warnings: [stale] }), null);
});
