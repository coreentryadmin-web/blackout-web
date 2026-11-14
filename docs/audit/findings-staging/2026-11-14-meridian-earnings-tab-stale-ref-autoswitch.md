## 2026-11-14 — [FINDING, P3 Meridian] Clicking into a different, already-reported earnings event force-jumped the detail panel's tab to "estimates" and silently overwrote the reader's saved default tab preference — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED — this PR |
| **Found by** | Round 562, Meridian non-earnings-tab sweep (admin-tooling / Meridian filter-scoping-leak and write-before-capture-ref follow-up to rounds 555/560) |
| **Scope** | `src/features/meridian/components/MeridianEventDetailPanel.tsx`; new pure helper `nextEarningsAutoSwitchTab` in `src/features/meridian/lib/meridian-earnings-tab-autoswitch.ts` |

### Summary

`MeridianEventDetailPanel` is a single, non-remounted component instance that renders whichever
timeline event the reader has selected (`MeridianDesk.tsx` does not key it by `item.id`, so the
same instance is reused across clicks). It carries three separate `useEffect`s meant to pick the
visible earnings tab:

1. A `useRef` baseline (`hadActualRef`) that forces the tab to `"estimates"` when `hasActual`
   transitions `false -> true` — intended for "a print just landed while I'm looking at this
   event."
2. An unconditional rule that forces `"estimates"` whenever `hasPostPrint` is true.
3. On `item.id` change (a different event selected), open on the reader's saved default tab
   (`readMeridianEarningsTabPref()`), per this file's own comment: *"Auto-switch rules above
   still win when a print lands mid-session"* — i.e. rule 3 is supposed to be the default, and
   rules 1/2 are supposed to be the exception, limited to a genuine transition.

### Root cause

`hadActualRef` is a single `useRef` that is updated on every effect run (`hadActualRef.current =
hasActual`) but is **never reset when `item.id` changes.** So the "transition" check in rule 1
actually compares the NEWLY selected event's `hasActual` against the PREVIOUSLY selected event's
leftover baseline — not against that event's own prior state. Clicking from an unreported event
(`hasActual=false`) straight into a different, already-reported event (`hasActual=true`) reads as
"a print just landed," even though nothing happened to the newly selected event at all; it simply
already had actual results before it was ever opened. Rule 2 has the identical defect with no
transition-gating whatsoever — it fires on every single render where `hasPostPrint` is true,
including the very first render of a freshly selected event.

This is made worse by `selectEarningsTab` doing double duty — it both `setEarningsTab(tab)` and
`writeMeridianEarningsTabPref(tab)` (the localStorage persistence):

```tsx
const selectEarningsTab = useCallback((tab: EarningsTab) => {
  setEarningsTab(tab);
  writeMeridianEarningsTabPref(tab);   // <- also persists
}, []);
```

Because React runs effects in declaration order within the same commit, rule 1/2 run BEFORE rule
3. When all three fire together (a brand-new `item.id` whose freshly-loaded data already has
`hasActual`/`hasPostPrint` true), rule 1 calls `selectEarningsTab("estimates")`, which writes
`"estimates"` into localStorage; rule 3 then calls `readMeridianEarningsTabPref()` — and reads
back the value rule 1 just wrote, not the reader's actual saved choice. The net effect: the panel
not only shows the wrong tab for this one click, it **destroys the reader's saved default tab
preference**, replacing it with `"estimates"` for every future visit, from a plain navigation
click that never should have touched it.

### Evidence

New test file `src/features/meridian/lib/meridian-earnings-tab-autoswitch.test.ts` includes a
`buggyPreFixTab()` harness that mirrors the three pre-fix effects exactly (including the
localStorage round-trip), proving the bug directly:

```
reader's saved pref:  "report"
action: click a different, already-reported event (hasActual: false -> true, different itemId)
pre-fix result:  rendered tab = "estimates"   (wrong — should stay on "report")
                 storedPref.value = "estimates"  (the saved preference itself is now corrupted)
```

8/8 tests pass against the new fixed helper (RED on the pre-fix simulation reproduced and
confirmed locally before the fix landed — this test asserts the OLD behavior to document the bug,
then asserts the NEW helper does not reproduce it):
```
$ npx tsx --experimental-test-module-mocks --test src/features/meridian/lib/meridian-earnings-tab-autoswitch.test.ts
# tests 8
# pass 8
# fail 0
```
Full Meridian test tree (94 tests across the `lib`/`components` directories): 94 pass, 0 fail.
`npx tsc --noEmit` clean.

### Fix

Replaced the three independent effects with one effect driven by a new pure helper,
`nextEarningsAutoSwitchTab(prev, next, savedPref)` (`meridian-earnings-tab-autoswitch.ts`), which
takes the FULL `{itemId, hasActual, hasPostPrint}` triple as both `prev` and `next`:

- `prev === null` or `prev.itemId !== next.itemId` → plain navigation → return the saved pref
  (or `"summary"`), never forced.
- Same `itemId`, `hasActual` or `hasPostPrint` transitioned `false -> true` → return `"estimates"`
  (the genuine "print landed while I'm looking at it" case).
- Same `itemId`, no transition → return `null` (no forced change).

The component now keeps a single `useRef<EarningsTabAutoSwitchState | null>` that is reseeded to
the CURRENT `{itemId, hasActual, hasPostPrint}` on every effect run — so a navigation to a new
`itemId` can never be misread as a transition of the previous item's state, and a real
within-item transition is still detected and still wins.

### Fix rationale / what was deliberately left unchanged

- Kept the exact same observable behavior for the two cases the original code's own comments
  describe correctly: a genuine mid-session print landing still force-jumps to `"estimates"`
  (now correctly scoped to the SAME item), and a plain navigation still opens on the reader's
  saved default tab.
- Did not change `selectEarningsTab`'s dual responsibility (state + persistence) — that is
  reasonable by itself; the bug was purely in which rule was allowed to call it and when.
- Extracted the decision as a pure function per the repo's issue-handling policy ("extract a pure
  testable helper if the decision logic is inline") rather than leaving it as inline hook logic,
  so the exact `prev`/`next`/`savedPref` matrix is independently testable without a DOM/React
  test harness.

### Blast radius

Single call site (`MeridianEventDetailPanel.tsx`); no other component reads `hadActualRef` or
duplicates this logic. `meridian-desk-prefs.ts`'s read/write functions are unchanged and still
used by the new effect exactly as before.
