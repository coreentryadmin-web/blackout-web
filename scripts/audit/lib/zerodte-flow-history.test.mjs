import { test } from "node:test";
import assert from "node:assert/strict";
import { dteFromExpiryAsOf } from "./zerodte-flow-history.mjs";

// ORACLE PARITY. zerodte-flow-history.mjs's own module comment claims `dteFromExpiryAsOf`
// "Mirror[s] flow-dte.ts's dteFromExpiry exactly (ET-session-anchored whole-day diff), just with
// the 'today' anchor supplied by the caller instead of defaulting to Date.now()" -- and even notes
// that the real `dteFromExpiry` ALREADY has an optional `nowMs` parameter "exactly what
// `dteFromExpiry`'s optional `nowMs` parameter exists for" -- yet this file has NEVER had a test
// file at all, so that claim has never actually been checked against the real function. Same bug
// class as swing-persistence-eval.test.mjs (PR #8010) and cortex-condor-oppose-eval.test.mjs: a
// mirror whose header claims exact parity with a named production function, with zero
// verification that it still holds.
//
// Imports the REAL `src/lib/flow-dte.ts` dteFromExpiry directly (not reimplemented) and sweeps a
// representative range of expiry/asOf combinations -- including the EDT/EST boundary this file's
// own `etWallClockToUtcMs`-style reasoning cares about elsewhere in this toolkit -- comparing
// every result against the mirror.
const { dteFromExpiry } = await import(
  new URL("../../../src/lib/flow-dte.ts", import.meta.url).pathname
);

test("ORACLE PARITY: dteFromExpiryAsOf agrees with the REAL flow-dte.ts dteFromExpiry across a representative sweep", () => {
  const asOfTimes = [
    "2026-11-14T15:00:00Z", // EST session, midday UTC
    "2026-11-14T23:30:00Z", // EST session, late UTC (still same ET calendar day pre-midnight)
    "2026-07-15T14:00:00Z", // EDT session, midday UTC
    "2026-07-15T23:45:00Z", // EDT session, late UTC (20:00-24:00 ET window this module's header
    //                          calls out as the exact class of bug flow-dte.ts was built to fix)
    "2026-03-09T16:00:00Z", // the Monday right after the 2026 spring-forward DST transition
    "2026-11-01T16:00:00Z", // the Sunday of the 2026 fall-back DST transition
  ];
  const expiries = [
    "2026-11-14", "2026-11-15", "2026-11-16", "2026-11-18",
    "2026-07-15", "2026-07-17", "2026-07-20",
    "2026-03-09", "2026-03-06",
    "2026-11-01", "2025-12-15", // a past expiry -- dte goes negative
  ];
  let compared = 0;
  for (const asOf of asOfTimes) {
    const asOfMs = Date.parse(asOf);
    for (const expiry of expiries) {
      const real = dteFromExpiry(expiry, asOfMs);
      const mirrored = dteFromExpiryAsOf(expiry, asOfMs);
      assert.equal(
        mirrored,
        real,
        `dte mismatch for expiry=${expiry} asOf=${asOf}: mirror=${mirrored}, real=${real}`
      );
      compared++;
    }
  }
  assert.ok(compared >= 60, "sweep should exercise a real, representative number of combinations");
});

test("dteFromExpiryAsOf: non-finite asOfMs/expiry returns undefined, never a guessed value", () => {
  assert.equal(dteFromExpiryAsOf("2026-11-15", NaN), undefined);
  assert.equal(dteFromExpiryAsOf(null, Date.parse("2026-11-14T15:00:00Z")), undefined);
  assert.equal(dteFromExpiryAsOf(undefined, Date.parse("2026-11-14T15:00:00Z")), undefined);
});
