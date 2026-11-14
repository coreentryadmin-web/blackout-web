import { strict as assert } from "node:assert";
import test from "node:test";
import {
  nextEarningsAutoSwitchTab,
  type EarningsTabAutoSwitchState,
} from "./meridian-earnings-tab-autoswitch";

/**
 * Mirrors the component's PRE-FIX logic exactly: three independent effects running in
 * declaration order against a real `localStorage`-backed pref (effect 1/2 call
 * `selectEarningsTab`, which both sets state AND writes the pref via
 * `writeMeridianEarningsTabPref` — so effect 3's own `readMeridianEarningsTabPref()` read sees
 * whatever effect 1/2 just wrote, not the reader's ORIGINAL saved choice). One `useRef` baseline
 * is updated every call regardless of whether the item changed. Used only to prove the bug this
 * file's real fix addresses actually existed — not part of the shipped code path.
 */
function buggyPreFixTab(
  hadActualRefCurrent: { value: boolean },
  itemChanged: boolean,
  next: { hasActual: boolean; hasPostPrint: boolean },
  storedPref: { value: string | null }
): string {
  let rendered = storedPref.value ?? "summary";
  const select = (tab: string) => {
    rendered = tab;
    storedPref.value = tab; // writeMeridianEarningsTabPref side effect
  };
  // Effect 1 (hasActual transition) — runs unconditionally, comparing against whatever the
  // ref held last, with no awareness that the item itself may have changed.
  if (next.hasActual && !hadActualRefCurrent.value) select("estimates");
  hadActualRefCurrent.value = next.hasActual;
  // Effect 2 (hasPostPrint) — also runs unconditionally.
  if (next.hasPostPrint) select("estimates");
  // Effect 3 (new item -> saved pref) — runs AFTER 1 and 2 when the item changed, reading
  // `storedPref` which 1/2 may have JUST overwritten above, in the same pass.
  if (itemChanged) select(storedPref.value ?? "summary");
  return rendered;
}

test("buggy pre-fix logic: switching to a DIFFERENT already-reported event force-jumps to estimates, stomping the reader's saved pref in localStorage too", () => {
  // Reader was on an event with no actual yet; ref baseline is false.
  const ref = { value: false };
  // Reader's saved default tab is "report" — chosen deliberately, not "estimates".
  const storedPref = { value: "report" };
  // They click a completely different event that already reported days ago.
  const result = buggyPreFixTab(ref, true, { hasActual: true, hasPostPrint: false }, storedPref);
  // This is the bug: a plain navigation to an unrelated already-reported event forces
  // "estimates" — effect 1 fires first and WRITES "estimates" into the pref store, so effect 3's
  // later read of "the saved pref" returns the value effect 1 just wrote, not the reader's
  // actual original choice. The reader's real saved preference is gone too, not just the
  // on-screen tab for this one view.
  assert.equal(result, "estimates");
  assert.equal(storedPref.value, "estimates", "the reader's saved pref itself got overwritten");
});

test("fixed helper: the same navigation opens on the saved pref instead", () => {
  const prev: EarningsTabAutoSwitchState = {
    itemId: "evt-a",
    hasActual: false,
    hasPostPrint: false,
  };
  const next: EarningsTabAutoSwitchState = {
    itemId: "evt-b",
    hasActual: true,
    hasPostPrint: false,
  };
  assert.equal(nextEarningsAutoSwitchTab(prev, next, "report"), "report");
});

test("fixed helper: first look at any event (no prev) opens on the saved pref, not forced", () => {
  const next: EarningsTabAutoSwitchState = {
    itemId: "evt-a",
    hasActual: true,
    hasPostPrint: true,
  };
  assert.equal(nextEarningsAutoSwitchTab(null, next, "history"), "history");
});

test("fixed helper: no saved pref at all falls back to summary on navigation", () => {
  const next: EarningsTabAutoSwitchState = {
    itemId: "evt-a",
    hasActual: false,
    hasPostPrint: false,
  };
  assert.equal(nextEarningsAutoSwitchTab(null, next, null), "summary");
});

test("fixed helper: a REAL mid-session actual-landing (same item) still force-jumps to estimates", () => {
  const prev: EarningsTabAutoSwitchState = {
    itemId: "evt-a",
    hasActual: false,
    hasPostPrint: false,
  };
  const next: EarningsTabAutoSwitchState = {
    itemId: "evt-a",
    hasActual: true,
    hasPostPrint: false,
  };
  assert.equal(nextEarningsAutoSwitchTab(prev, next, "report"), "estimates");
});

test("fixed helper: a REAL mid-session post-print landing (same item) still force-jumps to estimates", () => {
  const prev: EarningsTabAutoSwitchState = {
    itemId: "evt-a",
    hasActual: true,
    hasPostPrint: false,
  };
  const next: EarningsTabAutoSwitchState = {
    itemId: "evt-a",
    hasActual: true,
    hasPostPrint: true,
  };
  assert.equal(nextEarningsAutoSwitchTab(prev, next, "report"), "estimates");
});

test("fixed helper: same item, no change at all -> no forced switch (null)", () => {
  const state: EarningsTabAutoSwitchState = {
    itemId: "evt-a",
    hasActual: true,
    hasPostPrint: true,
  };
  assert.equal(nextEarningsAutoSwitchTab(state, { ...state }, "report"), null);
});

test("fixed helper: switching BACK to an event already known to have actual data does not re-force estimates", () => {
  // Reader looked at evt-a (already reported) earlier, then evt-b, then back to evt-a.
  // Only evt-a's OWN transition history should matter, and by construction there is none left
  // to replay here — the caller re-seeds `prev` to null (or to evt-a's last known state) on
  // every navigation, so this is just the "different item" case again.
  const prev: EarningsTabAutoSwitchState = {
    itemId: "evt-b",
    hasActual: false,
    hasPostPrint: false,
  };
  const next: EarningsTabAutoSwitchState = {
    itemId: "evt-a",
    hasActual: true,
    hasPostPrint: true,
  };
  assert.equal(nextEarningsAutoSwitchTab(prev, next, "positioning"), "positioning");
});
