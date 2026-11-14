// Pure-logic tests for swing-persistence-recall.mjs's cohort split — copied inline in the
// script itself (plain .mjs, no TS path aliases) but exercised here via a light re-import
// trick so the predicate logic doesn't drift silently from accumulation-store.ts's own
// meetsPersistence/hasCorroboration.
//
// 2026-09-08: BREAKOUT/PULLBACK_CONTINUATION/MEAN_REVERSION/FLOW_ACCUMULATION/SECTOR_ROTATION
// loosened from a flat 2-session/no-corroboration floor to 1-session+corroboration (matching
// EVENT_DRIVEN) after this script's own 90-day recall measurement found no forward-outcome
// benefit to the extra calendar-day wait (docs/audit/INTENTIONAL-DESIGN.md item #7).
import { test } from "node:test";
import assert from "node:assert/strict";
import { meetsPersistence, cohortFor } from "../swing-persistence-recall.mjs";
import { meetsPersistence as realMeetsPersistence } from "../../../src/lib/swing/accumulation-store.ts";
import { SWING_ARCHETYPES } from "../../../src/lib/swing/taxonomy.ts";

test("meetsPersistence: BREAKOUT clears on 1 session ONLY with 2+ independent signal kinds (2026-09-08 loosening)", () => {
  assert.equal(meetsPersistence({ archetype: "BREAKOUT", distinct_session_days: 1, last_session_signal_kinds: ["FLOW"] }), false, "a lone print never promotes");
  assert.equal(meetsPersistence({ archetype: "BREAKOUT", distinct_session_days: 1, last_session_signal_kinds: ["FLOW", "STRUCTURE"] }), true);
  assert.equal(meetsPersistence({ archetype: "BREAKOUT", distinct_session_days: 2, last_session_signal_kinds: [] }), true, "2nd session also satisfies corroboration's own fast-path");
});

test("meetsPersistence: event archetype (EVENT_DRIVEN) clears on 1 session ONLY with 2+ independent signal kinds", () => {
  assert.equal(meetsPersistence({ archetype: "EVENT_DRIVEN", distinct_session_days: 1, last_session_signal_kinds: ["FLOW"] }), false, "a lone print never promotes");
  assert.equal(meetsPersistence({ archetype: "EVENT_DRIVEN", distinct_session_days: 1, last_session_signal_kinds: ["FLOW", "CATALYST"] }), true);
  assert.equal(meetsPersistence({ archetype: "EVENT_DRIVEN", distinct_session_days: 2, last_session_signal_kinds: [] }), true, "2nd session also satisfies corroboration's own fast-path");
});

test("meetsPersistence: FAILED_BREAKDOWN clears on 1 session alone, no corroboration required", () => {
  assert.equal(meetsPersistence({ archetype: "FAILED_BREAKDOWN", distinct_session_days: 1, last_session_signal_kinds: [] }), true);
});

test("meetsPersistence: unclassified/unknown archetype falls back to the conservative 2-session default", () => {
  assert.equal(meetsPersistence({ archetype: "UNCLASSIFIED", distinct_session_days: 1, last_session_signal_kinds: ["FLOW", "CATALYST"] }), false);
  assert.equal(meetsPersistence({ archetype: "UNCLASSIFIED", distinct_session_days: 2, last_session_signal_kinds: [] }), true);
});

test("meetsPersistence: non-finite distinct_session_days is never a truthy accident", () => {
  assert.equal(meetsPersistence({ archetype: "BREAKOUT", distinct_session_days: NaN, last_session_signal_kinds: [] }), false);
});

test("cohortFor: an already-promoted row is CLEARED regardless of what the predicate alone would say", () => {
  assert.equal(
    cohortFor({ archetype: "BREAKOUT", distinct_session_days: 1, last_session_signal_kinds: [], promoted_position_id: 42 }),
    "CLEARED"
  );
});

test("cohortFor: a 1-session, single-kind BREAKOUT sighting (no corroboration yet) is BLOCKED", () => {
  assert.equal(
    cohortFor({ archetype: "BREAKOUT", distinct_session_days: 1, last_session_signal_kinds: ["FLOW"], promoted_position_id: null }),
    "BLOCKED"
  );
});

test("cohortFor: the live 2026-09-08 EWY shape (1 session, FLOW+VECTOR corroboration) is now CLEARED under the loosened rule", () => {
  // EWY's real signalKinds that day were ["FLOW", "VECTOR"] — 2 distinct kinds satisfies
  // corroboration, so this specific live anecdote flips from BLOCKED (pre-2026-09-08) to CLEARED.
  assert.equal(
    cohortFor({ archetype: "BREAKOUT", distinct_session_days: 1, last_session_signal_kinds: ["FLOW", "VECTOR"], promoted_position_id: null }),
    "CLEARED"
  );
});

// ── ORACLE PARITY (the check this file's own header comment claimed but never actually ran) ──
//
// This file's module header says the copy above is "exercised here via a light re-import trick
// so the predicate logic doesn't drift silently from accumulation-store.ts's own
// meetsPersistence/hasCorroboration" — but until this test, nothing here ever imported or ran
// the real accumulation-store.ts function. Every test above only calls the LOCAL copy against
// itself, which is tautological: it proves the copy is internally consistent, never that it
// still matches production. Proven live (git-stash-style, reverted after): silently reverting
// ONLY this file's PULLBACK_CONTINUATION entry back to its pre-2026-09-08 rule
// ({minDistinctSessions:2, requiresCorroboration:false}), while leaving taxonomy.ts's real rule
// untouched (1, true) — exactly the "one file updated, the other forgotten" drift #4606's own
// commit message had to call out by hand — left all 8 pre-existing tests in this file GREEN,
// because none of them happens to name PULLBACK_CONTINUATION (or MEAN_REVERSION,
// FLOW_ACCUMULATION, SECTOR_ROTATION, POST_EARNINGS_DRIFT — 5 of the mirror's 8 archetype rows
// have no dedicated assertion at all). A real future edit to any of those 5 would ship the same
// way: green CI, silently stale audit-tool math.
//
// The real `meetsPersistence` (accumulation-store.ts) and the mirrored copy
// (swing-persistence-recall.mjs) also have DIFFERENT calling conventions — the real one takes
// archetype as a second positional argument (`meetsPersistence(row, archetype)`); the copy reads
// `row.archetype` instead. This test calls each the way its own source actually expects, then
// compares outputs across every archetype in SWING_ARCHETYPES (+ null, the unclassified default)
// and a matrix of session/corroboration shapes — so a future rule edit made on only one side
// fails HERE, not silently in a stale recall measurement.
test("ORACLE PARITY: the mirrored meetsPersistence must agree with the REAL accumulation-store.ts one for every archetype", () => {
  const scenarios = [
    { distinct_session_days: 0, last_session_signal_kinds: [] },
    { distinct_session_days: 1, last_session_signal_kinds: [] },
    { distinct_session_days: 1, last_session_signal_kinds: ["FLOW"] },
    { distinct_session_days: 1, last_session_signal_kinds: ["FLOW", "STRUCTURE"] },
    { distinct_session_days: 2, last_session_signal_kinds: [] },
    { distinct_session_days: 3, last_session_signal_kinds: ["FLOW"] },
    { distinct_session_days: NaN, last_session_signal_kinds: ["FLOW", "STRUCTURE"] },
  ];
  const archetypes = [null, ...SWING_ARCHETYPES];
  for (const archetype of archetypes) {
    for (const scenario of scenarios) {
      const real = realMeetsPersistence(scenario, archetype);
      const mirrored = meetsPersistence({ ...scenario, archetype });
      assert.equal(
        mirrored,
        real,
        `archetype=${archetype} days=${scenario.distinct_session_days} kinds=${JSON.stringify(scenario.last_session_signal_kinds)}: ` +
          `mirrored copy says ${mirrored}, real accumulation-store.ts says ${real}`,
      );
    }
  }
});
